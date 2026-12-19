import { getBearer, type Envelope } from "./api";

export type ConnectionStatus = "live" | "reconnecting" | "stale" | "removed" | "kicked";

// The server closes with 1008 (policy violation) when the socket is no longer
// allowed in the room — the usual cause being that you were removed from the
// space. Retrying cannot fix that, so it is a terminal state, not a drop.
const CLOSE_POLICY_VIOLATION = 1008;

// 4001 is the room's own removal: the facilitator ejected you from this
// meeting, and you are still perfectly welcome in the space. A separate code
// because the two need separate screens — reusing 1008 would tell somebody
// they had lost access to everything over one round of planning poker. The
// close frame carries the facilitator's message, capped server-side at the
// 123 bytes a control frame can hold.
const CLOSE_REMOVED_FROM_SESSION = 4001;

/** The fixed seat-emote set; the server refuses anything else. */
export const SEAT_EMOTES = ["thumbs-up", "party", "laugh", "thinking", "heart"] as const;
export type SeatEmote = (typeof SEAT_EMOTES)[number];

/** How a throw was released: `ang` -15..15, `spd` 75..130. Absent means the default {0, 100}. */
export type Flick = { ang: number; spd: number };

/** Pulls a frame's flick into range; anything not two integers is dropped. */
function clampFlick(f: unknown): Flick | undefined {
  const { ang, spd } = (f ?? {}) as { ang?: unknown; spd?: unknown };
  if (!Number.isInteger(ang) || !Number.isInteger(spd)) return undefined;
  return { ang: Math.min(Math.max(ang as number, -15), 15), spd: Math.min(Math.max(spd as number, 75), 130) };
}

/** One reaction: `to` equals `from` for a self emote. `id` is the server's, minted once. */
/** `throwsOn`: the room's throws switch as the server read it when it accepted this; absent means on. */
export type Reaction = { id: string; from: string; to: string; emote: SeatEmote; throwsOn?: boolean; flick?: Flick };

type Options = {
  sessionId: string;
  /** Return false when the snapshot is older than the state already displayed. */
  onState: (state: Envelope) => boolean | void;
  /**
   * Somebody else was removed from this room. An event, not a snapshot: the
   * envelope says who is present, never who just stopped being.
   */
  onKick?: (userId: string) => void;
  /** Somebody in the room emoted on their seat or threw at someone. An event, not stored. */
  onEmote?: (reaction: Reaction) => void;
  /** `reason` is set only for a terminal close that carries one. */
  onStatus: (status: ConnectionStatus, reason?: string) => void;
};

const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 15_000; // must stay well under the 60s facilitator grace
const STALE_AFTER_MS = 10_000;

// Connects to /ws and keeps reconnecting with jittered capped exponential
// backoff — a naive fixed-interval loop would synchronize every client in the
// room into a reconnect stampede after a deploy.
export function connectSession({ sessionId, onState, onKick, onEmote, onStatus }: Options) {
  let ws: WebSocket | null = null;
  let attempts = 0;
  let closed = false;
  let retryTimer: number | undefined;
  let staleTimer: number | undefined;

  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  const url = `${proto}//${location.host}/ws?session=${encodeURIComponent(sessionId)}`;

  function open() {
    retryTimer = undefined;
    if (closed) return;
    // A framed page has no cookie; it offers its token as a subprotocol,
    // which is the one credential a browser WebSocket lets it set.
    const token = getBearer();
    const socket = token ? new WebSocket(url, ["parley.embed", token]) : new WebSocket(url);
    ws = socket;
    socket.onopen = () => {
      if (ws === socket && staleTimer === undefined) onStatus("live");
    };
    socket.onmessage = (ev) => {
      if (ws !== socket) return;
      let frame: unknown;
      try {
        frame = JSON.parse(ev.data);
      } catch {
        return; // Ignore unparseable frames.
      }
      // Every other frame on this socket is a session envelope, and the room
      // is rendered from the newest one. A kick is an event with no version,
      // so it has to be split off here or it would be stored as the envelope
      // and blank the whole table.
      const kick = (frame as { kick?: { userId?: unknown } } | null)?.kick;
      if (kick) {
        if (typeof kick.userId === "string" && kick.userId) onKick?.(kick.userId);
        return;
      }
      const emote = (frame as { emote?: { id?: unknown; userId?: unknown; emote?: unknown; to?: unknown; throwsOn?: unknown; flick?: unknown } } | null)?.emote;
      if (emote) {
        const name = emote.emote as SeatEmote;
        const { id, userId, to } = emote;
        if (typeof id === "string" && id && typeof userId === "string" && userId && SEAT_EMOTES.includes(name) && (to === undefined || typeof to === "string")) {
          const flick = to && to !== userId ? clampFlick(emote.flick) : undefined;
          onEmote?.({ id, from: userId, to: to || userId, emote: name, throwsOn: emote.throwsOn !== false, ...(flick && { flick }) });
        }
        return;
      }
      const snapshot = frame as Envelope | null;
      if (snapshot?.id !== sessionId || !Number.isFinite(snapshot.version)) return;
      const accepted = onState(snapshot);
      if (ws === socket && staleTimer !== undefined && accepted !== false) {
        // A transport handshake alone says nothing about the room state.
        clearTimeout(staleTimer);
        staleTimer = undefined;
        attempts = 0;
        onStatus("live");
      }
    };
    socket.onclose = (ev: CloseEvent) => {
      if (ws !== socket) return;
      ws = null;
      if (ev.code === CLOSE_POLICY_VIOLATION || ev.code === CLOSE_REMOVED_FROM_SESSION) {
        stop();
        if (ev.code === CLOSE_REMOVED_FROM_SESSION) onStatus("kicked", ev.reason ?? "");
        else onStatus("removed");
        return;
      }
      // Keep the timer handle until recovery, including after it has fired.
      const firstFailure = staleTimer === undefined;
      if (firstFailure) {
        staleTimer = window.setTimeout(() => onStatus("stale"), STALE_AFTER_MS);
      }
      const backoff = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** attempts);
      const delay = backoff / 2 + Math.random() * (backoff / 2);
      attempts += 1;
      retryTimer = window.setTimeout(open, delay);
      if (firstFailure) onStatus("reconnecting");
    };
    socket.onerror = () => {
      if (ws === socket) socket.close();
    };
  }

  function closeSocket() {
    const socket = ws;
    ws = null;
    socket?.close();
  }

  function stop() {
    closed = true;
    clearTimeout(retryTimer);
    clearTimeout(staleTimer);
    closeSocket();
  }

  function retry() {
    if (closed || staleTimer === undefined) return;
    clearTimeout(retryTimer);
    closeSocket();
    open();
  }

  open();
  return { stop, retry };
}
