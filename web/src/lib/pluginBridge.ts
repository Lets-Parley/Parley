import { ApiError, NetworkError, isActionName, type Envelope, type Person } from "./api";
import { PUBLIC_COLORS } from "./theme";

/**
 * The host half of the plugin UI bridge.
 *
 * A plugin's UI runs in an iframe sandboxed without `allow-same-origin`, so it
 * has an opaque origin, no cookies, no access to this document, and — under
 * `connect-src 'none'` — no way to reach the network at all. Everything it
 * ever sees arrives here first.
 *
 * # Authentication is by channel identity, not by origin
 *
 * An opaque frame reports its origin as the string `"null"`, and so does every
 * other opaque frame on the page, in another tab, or inside an ad. Checking
 * `event.origin === "null"` therefore proves nothing. The port is the
 * credential instead: one `MessageChannel` is created here, one half is
 * transferred to the frame in the handshake, and after that the host reads
 * nothing from `window.onmessage`. A port is unforgeable and unicast, so a
 * message that arrives on it came from the frame we handed it to.
 *
 * # Redaction happens here, before anything crosses
 *
 * `redactSession` builds the plugin's view field by field rather than deleting
 * fields out of the envelope, and it builds one only for a room running a
 * ceremony the framed plugin itself provides. A built-in room (poker, standup
 * or retrospective) and another plugin's room produce no view at all: the
 * consent screen says a session:read grant "cannot read a built-in room (poker,
 * standup or retrospective), or any other plugin's rooms"
 * (internal/plugin/describe.go), and the host functions
 * hold the same line on the server (`ownsKind` in internal/api/pluginsessions.go).
 * A projection that is never built for a room cannot forget to leave a field
 * of it out.
 */

/**
 * The largest single message either side may send, in bytes of UTF-8.
 *
 * 64 KiB is comfortably more than a session envelope for a room of fifty and
 * comfortably less than a payload that costs a frame to serialize. The cap is
 * on the encoded string because that is the thing that actually crosses, and
 * because measuring it is what stops a plugin wedging the host tab by handing
 * it a megabyte to parse on the main thread.
 *
 * Bytes, not JavaScript string length. A string's `.length` counts UTF-16 code
 * units, and a CJK or emoji-heavy payload is up to three bytes per unit — so a
 * cap read off `.length` was three times the documented budget for exactly the
 * text most likely to be large.
 */
export const MAX_MESSAGE_BYTES = 64 * 1024;

const encoder = new TextEncoder();

/**
 * Whether a message is over the wire cap.
 *
 * The two length bounds settle almost every message without encoding it at
 * all: a UTF-16 code unit is never fewer than one byte and never more than
 * three, so a string longer than the cap is certainly over it and a string a
 * third of the cap is certainly under. Only the band between them is encoded,
 * which keeps the inbound check cheaper than the parse it exists to avoid.
 */
export function overMessageCap(body: string): boolean {
  if (body.length > MAX_MESSAGE_BYTES) return true;
  if (body.length * 3 <= MAX_MESSAGE_BYTES) return false;
  return encoder.encode(body).length > MAX_MESSAGE_BYTES;
}

/**
 * The most messages a plugin may send per second.
 *
 * Real plugin UI sends a message per user gesture; 30 is an order of magnitude
 * above any human and an order of magnitude below a busy loop. Exceeding it is
 * treated as a fault rather than throttled, because a plugin that floods is
 * either broken or hostile and both want the same answer.
 */
export const MAX_MESSAGES_PER_SECOND = 30;

/**
 * The floor between two state pushes into the frame, in milliseconds.
 *
 * This is the host's own half of the bound: a room in a fast round can change
 * state many times a second, and re-serializing the envelope each time would
 * let the room's traffic — not the plugin's — become the load. Pushes coalesce
 * and the newest state wins, so the frame is never shown a stale frame it
 * cannot recover from.
 */
export const STATE_PUSH_INTERVAL_MS = 100;

/** How long the frame has to answer the handshake before it is given up on. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;

/** Why a bridge stopped trusting its frame. */
export type BridgeFailure =
  "handshake-timeout" | "oversize" | "oversize-outbound" | "flood" | "ungranted" | "malformed";

/** A participant, as a plugin sees one. */
export type PluginPerson = Pick<Person, "userId" | "name" | "avatarHue" | "spectator">;

/** The whole of what a plugin is ever told about a session. */
export type PluginSession = {
  id: string;
  kind: string;
  title: string;
  phase: string;
  revealed: boolean;
  version: number;
  facilitatorId: string;
  /**
   * The user id of whoever is looking at this frame, to compare with a
   * participant's `userId`; null when the host does not know. A signed-link
   * guest, a spectator and an embedded viewer are each a seat in the room and
   * are told their own id like anybody else.
   */
  selfId: string | null;
  endedAt: string | null;
  presence: string[];
  participants: PluginPerson[];
  /**
   * The document the plugin's own kind's StateFunc built — the same
   * client-safe state every member of the room is sent.
   */
  state: unknown;
};

/**
 * Whether a room runs a ceremony the named install provides.
 *
 * The envelope names the providing install for a plugin-owned kind that is on
 * offer, and nothing for a core kind or a switched-off one. An install's name
 * is unique within its org, and the panel list and the envelope are both the
 * room's own org's, so the name is the install.
 */
export function providesRoom(env: Envelope, plugin: string): boolean {
  return plugin !== "" && env.plugin?.name === plugin;
}

/** The grant that lets a plugin see session state at all. */
export const GRANT_SESSION_READ = "session:read";
/** The grant that lets a plugin propose an action the host then performs. */
export const GRANT_SESSION_ACT = "session:act";

/**
 * Whether a plugin may be told anything about a room: it holds `session:read`
 * and the room runs a ceremony it provides.
 *
 * One predicate, used both to decide whether a view is built and whether an
 * action's outcome is reported, so the two cannot drift apart.
 */
export function seesRoom(env: Envelope, grants: readonly string[], plugin: string): boolean {
  return grants.includes(GRANT_SESSION_READ) && providesRoom(env, plugin);
}

/**
 * The plugin's view of a session, built from the envelope a grant at a time.
 *
 * Returns null when the plugin holds no `session:read` grant — no grant means
 * no state, not a smaller state — and null for any room whose ceremony this
 * plugin does not provide. The second is the consent screen's promise, and it
 * is all or nothing: a frame in the chrome of a built-in room is told
 * neither the room's state nor who is seated in it.
 */
export function redactSession(
  env: Envelope,
  grants: readonly string[],
  plugin: string,
  selfId?: string,
): PluginSession | null {
  if (!seesRoom(env, grants, plugin)) return null;
  const revealed = env.revealed === true;
  return {
    id: env.id,
    kind: env.kind,
    title: env.title,
    phase: env.phase,
    revealed,
    version: env.version,
    facilitatorId: env.facilitatorId,
    // Which of the seats below is this browser's own. It is written here, in
    // the projection, so a room that gets no view gets no viewer either.
    selfId: selfId ?? null,
    endedAt: env.endedAt,
    presence: [...env.presence],
    // Nothing about the space or the org: which team a room belongs to is not
    // the plugin's business, and the envelope carries it for the app's routing.
    participants: env.participants.map((p) => ({
      userId: p.userId,
      name: p.name,
      avatarHue: p.avatarHue,
      spectator: p.spectator,
    })),
    // Only ever the plugin's own kind here, whose StateFunc already decided
    // what is client-safe for every member of the room.
    state: env.state ?? {},
  };
}

/** The design tokens as the frame receives them: name to color, nothing else. */
export function currentTokens(root: HTMLElement = document.documentElement): Record<string, string> {
  const computed = getComputedStyle(root);
  const tokens: Record<string, string> = {};
  for (const token of Object.keys(PUBLIC_COLORS)) {
    const value = computed.getPropertyValue(`--color-${token}`).trim();
    if (value) tokens[token] = value;
  }
  return tokens;
}

/** The host's light or dark, which the frame applies as its `color-scheme`. */
export function currentScheme(root: HTMLElement = document.documentElement): "light" | "dark" {
  const pinned = root.getAttribute("data-theme");
  if (pinned === "light" || pinned === "dark") return pinned;
  return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

const REFUSALS: Record<number, string> = {
  400: "invalid",
  401: "forbidden",
  403: "forbidden",
  404: "not-found",
  409: "conflict",
  429: "rate-limited",
  // The server could not take the request right now and nothing was done; the
  // same request may succeed a moment later.
  503: "busy",
};

/**
 * Why an action was refused, as the frame is told it.
 *
 * A code from this list and nothing else. The server's own sentence is written
 * for the person and stays in the host; an unexpected failure's message could
 * say anything at all, so it is never the thing that crosses.
 */
export function refusalReason(e: unknown): string {
  if (e instanceof NetworkError) return "unreachable";
  if (e instanceof ApiError) return REFUSALS[e.status] ?? "failed";
  return "failed";
}

/**
 * A per-plugin crash breaker.
 *
 * A plugin whose frame keeps dying is not retried forever: after `limit`
 * crashes inside `windowMs` the panel stops reloading it and says so. The
 * window slides, so a plugin that crashed twice last hour starts today with a
 * clean slate.
 */
export class CrashBreaker {
  private readonly crashes: number[] = [];
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(limit = 3, windowMs = 60_000, now: () => number = () => Date.now()) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.now = now;
  }

  crashed(): void {
    this.crashes.push(this.now());
  }

  open(): boolean {
    const cutoff = this.now() - this.windowMs;
    while (this.crashes.length && this.crashes[0] < cutoff) this.crashes.shift();
    return this.crashes.length >= this.limit;
  }

  reset(): void {
    this.crashes.length = 0;
  }
}

export type PluginBridgeOptions = {
  /** The frame's `contentWindow`. The handshake is the only thing sent to it. */
  target: Window;
  /** The install this frame belongs to. Only its own rooms are pushed. */
  plugin: string;
  grants: readonly string[];
  /**
   * Performs an action the plugin proposed, using the user's own session. The
   * plugin never sees a credential, and can only ask for what the user could
   * already do — the server re-checks every one of them.
   */
  onAction: (action: string, payload: unknown) => Promise<unknown>;
  onFailure: (reason: BridgeFailure) => void;
  handshakeTimeoutMs?: number;
  /** Overridden in tests; by default the port does the sending. */
  send?: (body: string) => void;
};

export type PluginBridge = {
  /** Transfers the port. Called once, on frame load. */
  handshake: () => void;
  /**
   * Pushes redacted state into the frame, coalesced; a `null` state, once,
   * when the user leaves one of the plugin's own rooms for one it does not provide.
   */
  sendState: (env: Envelope, selfId?: string) => void;
  /** Pushes the current design tokens so plugin UI re-themes with the app. */
  sendTokens: (tokens: Record<string, string>, scheme?: "light" | "dark") => void;
  /** Test seam: feed one raw inbound message as the port would. */
  receive: (body: unknown) => void;
  close: () => void;
};

export function createPluginBridge(opts: PluginBridgeOptions): PluginBridge {
  const channel = new MessageChannel();
  let closed = false;
  let shook = false;
  let pending: string | null = null;
  let pushTimer: ReturnType<typeof setTimeout> | null = null;
  // Whether the frame may be holding a view of a room: set when a view is
  // queued, cleared when the clear is. A toolbar or export-menu frame is keyed
  // by install name, so it and this bridge outlive a move to another room.
  let holdsView = false;
  let lastTheme = "";
  // The room the frame is in, as last pushed. It decides what an action's
  // result may say.
  let room: Envelope | null = null;
  const stamps: number[] = [];

  const timeout = setTimeout(() => {
    if (!shook) {
      // An explicit failure, never a blank rectangle: the panel renders a card
      // saying the plugin did not answer.
      opts.onFailure("handshake-timeout");
    }
  }, opts.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS);

  const send =
    opts.send ??
    ((body: string) => {
      channel.port1.postMessage(body);
    });

  function post(message: unknown, failure: BridgeFailure): void {
    if (closed) return;
    const body = JSON.stringify(message);
    if (overMessageCap(body)) {
      opts.onFailure(failure);
      return;
    }
    send(body);
  }

  function receive(raw: unknown): void {
    if (closed) return;
    if (typeof raw !== "string") {
      opts.onFailure("malformed");
      return;
    }
    if (overMessageCap(raw)) {
      // Dropped before parsing. Parsing is the expensive half, so a cap that
      // only ran afterwards would not bound anything.
      opts.onFailure("oversize");
      return;
    }
    const now = Date.now();
    while (stamps.length && stamps[0] <= now - 1000) stamps.shift();
    if (stamps.length >= MAX_MESSAGES_PER_SECOND) {
      opts.onFailure("flood");
      close();
      return;
    }
    stamps.push(now);

    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      opts.onFailure("malformed");
      return;
    }
    if (!message || typeof message !== "object") {
      opts.onFailure("malformed");
      return;
    }
    const { type, id, action, payload } = message as Record<string, unknown>;
    if (type === "hello" || type === "ready") return;
    if (type !== "act" || typeof action !== "string") {
      opts.onFailure("malformed");
      return;
    }
    // The name the frame sent becomes a path segment. Unscreened it is a path
    // expression rather than a name: "../../../me" is normalized out of
    // /api/sessions/{id}/actions/ by the same URL parser fetch uses, and the
    // request that results carries the user's own cookie, is genuinely
    // same-origin, and lands outside the only route group that audits plugin
    // actions. So the name is screened here, before it reaches onAction, and
    // a name that is not a plain action name is malformed input like any
    // other — it is not a capability refusal, because no capability would
    // have permitted it.
    if (!isActionName(action)) {
      opts.onFailure("malformed");
      return;
    }
    // The frame learns how its action went only if it sent an id to answer by,
    // and the id is echoed only if it is a plain counter: an older frame sends
    // none and is told nothing, as before.
    //
    // What the server answered is information about the room: a refusal says
    // the viewer is not the facilitator, a conflict that the room has ended,
    // a 404 which actions its kind has. So it is reported exactly where a view
    // of the room would be built, and anywhere else the frame is told one
    // thing whatever happened.
    const disclose = room !== null && seesRoom(room, opts.grants, opts.plugin);
    const reply = (result: { ok: true } | { ok: false; reason: string }) => {
      if (typeof id === "number" && Number.isSafeInteger(id) && id >= 0) {
        post({ type: "result", id, ...result }, "oversize-outbound");
      }
    };
    const answer = (result: { ok: true } | { ok: false; reason: string }) =>
      reply(disclose ? result : { ok: false, reason: "unknown" });
    if (!opts.grants.includes(GRANT_SESSION_ACT)) {
      // The grant is checked here, on the host side, because this is the only
      // side that can be trusted to check it.
      opts.onFailure("ungranted");
      // The plugin's own manifest, not the room: said plainly everywhere.
      reply({ ok: false, reason: "ungranted" });
      return;
    }
    opts.onAction(action, payload ?? {}).then(
      () => answer({ ok: true }),
      (e: unknown) => answer({ ok: false, reason: refusalReason(e) }),
    );
  }

  // The pending push is held as the finished body rather than as the envelope.
  // Redacting and serializing is the expensive half, the size check needs the
  // finished string anyway, and doing it once per sendState rather than once
  // for the check and again at the flush is the difference between one pass
  // over the envelope and three.
  function flush(): void {
    pushTimer = null;
    const body = pending;
    pending = null;
    if (body === null || closed) return;
    send(body);
  }

  function close(): void {
    if (closed) return;
    // The last thing the frame hears, so no action it proposed is left
    // waiting on an answer that can no longer come.
    send('{"type":"closed"}');
    closed = true;
    clearTimeout(timeout);
    if (pushTimer) clearTimeout(pushTimer);
    channel.port1.onmessage = null;
    channel.port1.close();
    channel.port2.close();
  }

  channel.port1.onmessage = (event: MessageEvent) => receive(event.data);
  channel.port1.start();

  return {
    handshake() {
      if (shook || closed) return;
      shook = true;
      clearTimeout(timeout);
      // "*" is the only target origin an opaque frame can be addressed by, and
      // it is safe precisely because the payload is a port and nothing else:
      // there is no secret in this message to misdirect.
      // `results` tells the frame this host answers each action, so one that
      // does not is something the frame can know rather than wait out.
      opts.target.postMessage({ parley: "bridge", results: true }, "*", [channel.port2]);
    },
    sendState(env: Envelope, selfId?: string) {
      if (closed) return;
      room = env;
      const session = redactSession(env, opts.grants, opts.plugin, selfId);
      let body: string;
      if (session) {
        body = JSON.stringify({ type: "state", state: session });
        if (overMessageCap(body)) {
          opts.onFailure("oversize-outbound");
          pending = null;
          return;
        }
        holdsView = true;
      } else {
        // A room this plugin does not provide. Building no view of it is not
        // enough: a frame that was handed the last room would go on holding
        // its title, roster and state. So it is told, once, that there is no
        // room — through the coalescer, so a view still waiting to be flushed
        // is replaced rather than delivered late — and then nothing until one
        // of its own rooms comes back. A frame that never held one is sent
        // nothing at all.
        if (!holdsView) return;
        holdsView = false;
        body = JSON.stringify({ type: "state", state: null });
      }
      // Coalescing: the newest state wins and at most one push lands per
      // interval, so a busy room cannot become the frame's load. Newest, not
      // oldest — a frame left holding a superseded round has no way to know
      // it is stale.
      pending = body;
      if (pushTimer) return;
      pushTimer = setTimeout(flush, STATE_PUSH_INTERVAL_MS);
    },
    sendTokens(tokens: Record<string, string>, scheme?: "light" | "dark") {
      const body = JSON.stringify({ type: "tokens", tokens, scheme });
      // A theme change is announced by more than one signal, and the frame
      // needs to hear about it once.
      if (body === lastTheme) return;
      lastTheme = body;
      post({ type: "tokens", tokens, scheme }, "oversize-outbound");
    },
    receive,
    close,
  };
}

/**
 * The path a plugin's sandbox document is served from. It is the one route on
 * this instance that is allowed to be framed — see internal/api/pluginframe.go.
 * A full room says so, and gets the page color instead of a card's.
 */
export function pluginFramePath(name: string, version: string, room = false, bundle?: string): string {
  const query = new URLSearchParams();
  if (room) query.set("slot", "room");
  if (bundle) query.set("bundle", bundle);
  return `/plugin-ui/${encodeURIComponent(name)}/${encodeURIComponent(version)}${query.size ? `?${query}` : ""}`;
}

/**
 * The sandbox attribute, spelled out once so it is impossible to widen by
 * accident.
 *
 * `allow-scripts` and nothing else. `allow-same-origin` is the attribute that
 * would undo the whole thing: with it the frame shares this document's origin,
 * which means cookies, the API as the user, and a monkey-patchable fetch — a
 * grant it can bypass in three lines. Without it the frame gets an opaque
 * origin without needing a second HTTP origin to serve it from.
 */
export const PLUGIN_SANDBOX = "allow-scripts";
