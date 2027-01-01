import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, type Envelope } from "./api";
import { connectSession, mergeFrame, type BoardCursor, type ConnectionStatus, type Reaction, type RemoteCursor } from "./socket";

/** How long a received reaction is kept for a stage that mounts late; older ones never replay. */
export const REACTION_TTL_MS = 3000;

export type ReceivedReaction = Reaction & { at: number };

/** First wait before a failed catch-up fetch is tried again; doubles up to the maximum. */
const REFETCH_STEP_MS = 250;
const REFETCH_BASE_MS = 500;
const REFETCH_MAX_MS = 15_000;

/** The reactions the stage subscribes to: held outside React state, so an emote never re-renders the room. */
export type ReactionFeed = { get: () => ReceivedReaction[]; subscribe: (on: () => void) => () => void };

function reactionFeed() {
  let list: ReceivedReaction[] = [];
  let timer = 0;
  const subs = new Set<() => void>();
  const set = (next: ReceivedReaction[]) => {
    list = next;
    subs.forEach((on) => on());
    clearTimeout(timer);
    if (list.length) timer = window.setTimeout(() => set(list.filter((r) => r.at > Date.now() - REACTION_TTL_MS)), REACTION_TTL_MS);
  };
  return {
    get: () => list,
    subscribe: (on: () => void) => {
      subs.add(on);
      return () => void subs.delete(on);
    },
    push: (reaction: Reaction) => {
      // A cross-replica echo carries the same id: one reaction.
      if (list.some((r) => r.id === reaction.id)) return;
      const cut = Date.now() - REACTION_TTL_MS;
      set([...list.filter((r) => r.at > cut), { ...reaction, at: Date.now() }]);
    },
  };
}

// Cursor updates never enter the session query or re-render the entire room.
export type CursorFeed = {
  send: (cursor: BoardCursor) => void;
  subscribe: (listener: (entries: RemoteCursor[]) => void) => () => void;
};

function cursorFeed() {
  const listeners = new Set<(entries: RemoteCursor[]) => void>();
  let send: CursorFeed["send"] | undefined;
  return {
    bind: (sender?: CursorFeed["send"]) => { send = sender; },
    send: (cursor: BoardCursor) => send?.(cursor),
    push: (entries: RemoteCursor[]) => listeners.forEach((listener) => listener(entries)),
    subscribe: (listener: (entries: RemoteCursor[]) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export function useSession(
  id: string,
  active = true,
  onTransition?: (previous: Envelope, next: Envelope) => void,
  identityKey = "",
) {
  const qc = useQueryClient();
  const transition = useRef(onTransition);
  const retrySocket = useRef<(() => void) | null>(null);
  useEffect(() => {
    transition.current = onTransition;
  }, [onTransition]);
  const [status, setStatus] = useState<ConnectionStatus>("live");
  // The facilitator's parting message, off the close frame. It has no home in
  // the envelope: by the time it is said this client has no socket left.
  const [kickReason, setKickReason] = useState("");
  // Somebody ELSE being removed. Carried with a sequence number so two
  // removals of the same person — a rejoin and a second boot — are two events
  // rather than one object React sees as unchanged.
  const [kicked, setKicked] = useState<{ userId: string; seq: number } | null>(null);
  // Reactions keyed by the server's event id, stamped with this client's
  // receive time, dropped once older than REACTION_TTL_MS. One feed per
  // session, so another room's reactions are never shown here.
  // A new room starts a new feed.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const feed = useMemo(() => reactionFeed(), [id]);
  // Rebuild the socket only when one known identity replaces another. The
  // first id arriving after /api/me loads is not a change of identity.
  const [identity, setIdentity] = useState({ key: identityKey, generation: 0 });
  if (identity.key !== identityKey) {
    setIdentity({
      key: identityKey,
      generation: identity.key && identityKey ? identity.generation + 1 : identity.generation,
    });
  }

  // A new socket identity must not relay a pointer from the previous room.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const cursors = useMemo(() => cursorFeed(), [id, identity.generation]);

  // The first snapshot accepted after a reconnect, by either transport: what
  // it shows happened while this client was away. Set where the cache accepts
  // it, so the render that shows it carries the marker too. Only a snapshot
  // fetched or received on the current connection counts; a GET started
  // before the drop is from an older epoch.
  const resyncing = useRef(false);
  const catchUp = useRef<Envelope | null>(null);
  const epoch = useRef(0);
  const born = useRef(new WeakMap<object, number>());

  const query = useQuery({
    queryKey: ["session", id],
    queryFn: async () => {
      const at = epoch.current;
      const env = await api<Envelope>("GET", `/api/sessions/${encodeURIComponent(id)}`);
      born.current.set(env, at);
      return env;
    },
    staleTime: Infinity,
    retry: false,
    enabled: active,
    // Version guard on the refetch path too: a GET response computed before a
    // concurrent mutation must not overwrite a newer WS frame.
    structuralSharing: (oldData, newData) => {
      const o = oldData as Envelope | undefined;
      const n = newData as Envelope;
      // Both socket frames and GETs land here. A rejected frame comes back
      // as the cached envelope itself and leaves catch-up pending.
      // A GET from before a reconnect is dropped whole: it is not catch-up.
      if (o && (o === n || o.version > n.version || (born.current.get(n) ?? epoch.current) < epoch.current)) return o;
      if (resyncing.current && born.current.get(n) === epoch.current) {
        resyncing.current = false;
        catchUp.current = n;
      }
      return n;
    },
  });

  useEffect(() => {
    // A guest who has left must stop presenting the spent credential — an
    // inactive caller tears the socket down immediately rather than at unmount.
    if (!active) return;
    let previousFrame: Envelope | undefined;
    let reconnecting = false;
    resyncing.current = false;
    catchUp.current = null;
    const queryKey = ["session", id];
    // The newest version a skipped delta promised. One loop fetches until the
    // room has it: frames that arrive meanwhile only raise the target.
    let wanted = 0;
    let fetching = false;
    let stopped = false;
    const shown = () => qc.getQueryData<Envelope>(queryKey)?.version ?? -1;
    const isBehind = () => !stopped && shown() < wanted;
    const fillGap = async (version: number) => {
      wanted = Math.max(wanted, version);
      if (fetching) return;
      fetching = true;
      let wait = REFETCH_BASE_MS;
      while (isBehind()) {
        const before = shown();
        // Joins a fetch already under way. A failure lands in the query's state.
        await qc.refetchQueries({ queryKey, exact: true }, { cancelRefetch: false });
        const { error } = qc.getQueryState(queryKey) ?? {};
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) break;
        if (!isBehind()) break;
        if (shown() > before) {
          // Moved on, though not far enough: no reason to slow down, but a busy
          // board must not be fetched back to back.
          wait = REFETCH_BASE_MS;
          await new Promise((done) => setTimeout(done, REFETCH_STEP_MS));
        } else {
          // Jittered, so a room that missed the same frame does not retry as one.
          await new Promise((done) => setTimeout(done, wait / 2 + Math.random() * (wait / 2)));
          wait = Math.min(REFETCH_MAX_MS, wait * 2);
        }
      }
      fetching = false;
    };
    const connection = connectSession({
      sessionId: id,
      onState: (frame) => {
        const current = qc.getQueryData<Envelope>(queryKey);
        const env = mergeFrame(current, frame);
        if (env === "gap") void fillGap(frame.version);
        // A delta at the version shown says the room is current.
        if (env === "stale") return frame.version === current?.version;
        if (env === "gap") return false;
        if (current && current.version > env.version) return false;
        if (!previousFrame) {
          previousFrame = env;
        } else if (env.version > previousFrame.version) {
          const previous = previousFrame;
          previousFrame = env;
          transition.current?.(previous, env);
        }
        // Drop anything older than what we already show — a refetch racing a
        // broadcast must never regress the board.
        born.current.set(env, epoch.current);
        qc.setQueryData<Envelope>(["session", id], (prev) =>
          prev && prev.version > env.version ? prev : env,
        );
        return true;
      },
      onEmote: feed.push,
      onCursors: cursors.push,
      onKick: (userId) => {
        cursors.push([{ userId, gone: true }]);
        setKicked((prev) => ({ userId, seq: (prev?.seq ?? 0) + 1 }));
      },
      onStatus: (s, reason) => {
        setStatus(s);
        if (s === "reconnecting") {
          previousFrame = undefined;
          reconnecting = true;
          resyncing.current = true;
          epoch.current += 1;
        }
        if (s === "kicked") setKickReason(reason ?? "");
        if (s === "live") {
          qc.invalidateQueries({ queryKey: ["session", id] });
          if (reconnecting) {
            reconnecting = false;
            void qc.refetchQueries({ queryKey: ["me"], exact: true, type: "active" });
          }
        }
      },
    });
    cursors.bind(connection.sendCursor);
    retrySocket.current = connection.retry;
    return () => {
      stopped = true;
      retrySocket.current = null;
      cursors.bind();
      connection.stop();
    };
  }, [id, qc, active, identity.generation, feed, cursors]);

  function retryConnection() {
    retrySocket.current?.();
    void qc.invalidateQueries({ queryKey: ["session", id] });
  }

  return { ...query, status, kickReason, kicked, retryConnection, catchUp: catchUp.current?.id === id ? catchUp.current : null, cursors: cursors as CursorFeed, reactions: feed as ReactionFeed };
}
