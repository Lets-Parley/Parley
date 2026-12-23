import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Envelope } from "./api";
import { connectSession, type ConnectionStatus, type Reaction } from "./socket";

/** How long a received reaction is kept for a stage that mounts late; older ones never replay. */
export const REACTION_TTL_MS = 3000;

export type ReceivedReaction = Reaction & { at: number };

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
    const connection = connectSession({
      sessionId: id,
      onState: (env) => {
        const current = qc.getQueryData<Envelope>(["session", id]);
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
      onKick: (userId) => setKicked((prev) => ({ userId, seq: (prev?.seq ?? 0) + 1 })),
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
    retrySocket.current = connection.retry;
    return () => {
      retrySocket.current = null;
      connection.stop();
    };
  }, [id, qc, active, identity.generation, feed]);

  function retryConnection() {
    retrySocket.current?.();
    void qc.invalidateQueries({ queryKey: ["session", id] });
  }

  return { ...query, status, kickReason, kicked, retryConnection, catchUp: catchUp.current?.id === id ? catchUp.current : null, reactions: feed as ReactionFeed };
}
