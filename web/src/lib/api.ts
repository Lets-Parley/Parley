import type { SeatEmote } from "./socket";

export class ApiError extends Error {
  status: number;
  /** Seconds from the response's Retry-After header, when the server sent one. */
  retryAfter?: number;
  /** Per-field messages, when the server refused named fields of a form. */
  fields?: Record<string, string>;
  /** The parsed error body, for refusals that carry more than a message. */
  body?: unknown;
  constructor(status: number, message: string, retryAfter?: number, fields?: Record<string, string>, body?: unknown) {
    super(message);
    this.body = body;
    this.status = status;
    this.retryAfter = retryAfter;
    this.fields = fields;
  }
}

/** An HTTP success that does not match the expected response. */
export class ApiProtocolError extends Error {
  readonly status?: number;
  constructor(status?: number) {
    super("The server sent an unreadable response.");
    this.name = "ApiProtocolError";
    this.status = status;
  }
}

/**
 * Fetch returned no HTTP response. A write may still have reached the server.
 * Extend TypeError to preserve the existing contract for callers of fetch.
 */
export class NetworkError extends TypeError {}

/**
 * The user-facing text for anything `api()` throws.
 *
 * A transport failure carries the browser's own wording — "Failed to fetch" in
 * Chrome, "Load failed" in Safari — which is neither actionable nor consistent,
 * so it is replaced here rather than rendered. Everything else keeps its own
 * message: the server writes those, and they are already written for a reader.
 */
/** The stable `code` a refusal carries, for pages that branch on which one it was. */
export function errorCode(e: unknown): string | undefined {
  if (!(e instanceof ApiError) || typeof e.body !== "object" || e.body === null) return undefined;
  const code = (e.body as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * "Session", "this instance" and "room code" are the API's words; the app says
 * room, this server and join code. Whole sentences only, so a message that
 * merely contains one of those words passes through as the server wrote it.
 */
const APP_WORDS: Record<string, string> = {
  "this session has ended": "This room has ended",
  "story limit reached for this session": "story limit reached for this room",
  "that story is not in this session": "that story is not in this room",
  "an estimate has to be a card from this session's deck": "an estimate has to be a card from this room's deck",
  "that vote is not in this session's deck": "that vote is not in this room's deck",
  "could not update session config": "could not update room settings",
  "standup webhooks need PLUGIN_SECRET_KEY set on this instance, so the signing secret can be stored encrypted":
    "standup webhooks need PLUGIN_SECRET_KEY set on this server, so the signing secret can be stored encrypted",
  "that host is not on this instance's webhook allowlist; the operator sets STANDUP_WEBHOOK_HOSTS":
    "that host is not on this server's webhook allowlist; the operator sets STANDUP_WEBHOOK_HOSTS",
  "this instance has no accounts, so every visitor would be in the org — org-visible spaces need sign-in configured":
    "this server has no accounts, so every visitor would be in the org — org-visible spaces need sign-in configured",
  "you have created as many orgs as this instance allows": "you have created as many orgs as this server allows",
  "the plugin catalog is not available on this instance": "the plugin catalog is not available on this server",
  "the bundle is not signed by a key this instance trusts": "the bundle is not signed by a key this server trusts",
  "plugins are not enabled on this instance": "plugins are not enabled on this server",
  "no plugin host is running on this instance": "no plugin host is running on this server",
};
// Plugin errors can include a name, version or nested verification failure.
const PLUGIN_WORDS = {
  "bundle is signed by a key this instance does not trust": "bundle is signed by a key this server does not trust",
  "the stored bundle for this name and version is not trusted by this instance": "the stored bundle for this name and version is not trusted by this server",
  "that session kind name is already taken on this instance": "that room kind name is already taken on this server",
  "that session kind declaration is not valid": "that room kind declaration is not valid",
};

export function appWords(message: string): string {
  if (Object.hasOwn(APP_WORDS, message)) return APP_WORDS[message];
  for (const [sentence, wording] of Object.entries(PLUGIN_WORDS)) {
    message = message.replace(sentence, wording);
  }
  return message;
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return appWords(e.message);
  if (e instanceof NetworkError) return "Can't reach the server — check your connection and try again.";
  return e instanceof Error && e.message ? e.message : "Something went wrong. Try again.";
}

/**
 * The embedded-session token, set only by the meeting-client documents. A
 * framed page never receives Parley's cookie, so while this is set every
 * request carries the token instead and sends no cookie at all. The ordinary
 * app never sets it and keeps its cookie.
 */
let bearer = "";
export function setBearer(token: string) {
  bearer = token;
}
export function getBearer(): string {
  return bearer;
}

async function request(
  method: string,
  path: string,
  body?: unknown,
  /**
   * Extra request headers. The plugin bridge uses it to name the plugin that
   * proposed an action, so a host-mediated call is attributable to the surface
   * it came from without the plugin ever holding a credential of its own.
   */
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  let resp: Response;
  try {
    resp = await fetch(path, {
      method,
      credentials: bearer ? "omit" : "same-origin",
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        ...extraHeaders,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (e) {
    // Offline, DNS failure, TLS refusal, the server simply gone. Retagged so
    // the browser's own wording never reaches a screen.
    throw new NetworkError(e instanceof Error ? e.message : "network failure");
  }
  if (!resp.ok) {
    // Legacy handlers send JSON errors with a text/plain media type.
    const data = await readJSON(resp);
    const error = data as { error?: unknown; fields?: Record<string, string> } | null | undefined;
    const msg = typeof error?.error === "string" ? error.error : "Something went wrong talking to the server.";
    const ra = Number(resp.headers?.get("Retry-After"));
    throw new ApiError(resp.status, msg, Number.isFinite(ra) && ra > 0 ? ra : undefined, error?.fields, data);
  }
  return resp;
}

export async function downloadRoomCSV(sessionId: string) {
  const response = await request("GET", `/api/sessions/${encodeURIComponent(sessionId)}/export.csv`);
  if (response.status !== 200 || !/^text\/csv(?:;|$)/i.test(response.headers.get("Content-Type") ?? "")) {
    throw new ApiProtocolError(response.status);
  }
  const filename = /filename="([a-z0-9-]+\.csv)"/i.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
  const link = document.createElement("a");
  link.download = filename ?? "session.csv";
  const url = URL.createObjectURL(await response.blob());
  link.href = url;
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

async function readJSON(resp: Response): Promise<unknown> {
  try {
    return JSON.parse(await resp.text());
  } catch {
    return undefined;
  }
}

export async function api<T = unknown>(
  method: string,
  path: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
  signal?: AbortSignal,
): Promise<T> {
  const resp = await request(method, path, body, extraHeaders, signal);
  const isRead = method.toUpperCase() === "GET";
  const isIdentity = path === "/api/me" && (isRead || method === "POST");
  const isSpaceCreate = method === "POST" && path === "/api/spaces";
  if (resp.status === 204) {
    // Older mutation callers still share the JSON and no-content paths.
    if (isRead || isIdentity || isSpaceCreate) throw new ApiProtocolError(resp.status);
    return undefined as T;
  }
  const data = await readJSON(resp);
  if (data === undefined || (isIdentity && !isMe(data)) ||
      (isRead && path === "/api/spaces" && !isMembershipList(data))) {
    throw new ApiProtocolError(resp.status);
  }
  return data as T;
}

/** Use for routes whose success contract has no body. */
export async function apiNoContent(
  method: string,
  path: string,
  body?: unknown,
): Promise<void> {
  const resp = await request(method, path, body);
  if (resp.status !== 204) throw new ApiProtocolError(resp.status);
}

function isMe(value: unknown): value is Me {
  const me = value as Partial<Me> | null;
  return !!me && typeof me.id === "string" && !!me.id.trim() &&
    typeof me.name === "string" && Number.isFinite(me.avatarHue) &&
    (me.linkSessionId === undefined || (typeof me.linkSessionId === "string" && !!me.linkSessionId.trim()));
}

/** avatarIcon is a client-side id, opaque to the server; empty means unset. */
export type Me = {
  id: string;
  name: string;
  avatarHue: number;
  avatarIcon?: string;
  /** Saved preference; absent on older servers means disabled. */
  notificationSounds?: boolean;
  /** Say other people's throws in the room's live region, not only those at you. */
  announceThrows?: boolean;
  /** Rises with every settings write; absent for a link guest and on answers that do not read it. */
  settingsVersion?: number;
  /**
   * Set only for a link guest: the one room this identity may take part in,
   * and when its seat runs out. Absent for an ordinary account, so their
   * presence is what says "this is a link identity" when nothing local does.
   */
  linkSessionId?: string;
  linkExpiresAt?: string;
  /** False when the server has join-code lookup off; absent (older servers, guests) means unknown. */
  joinCodeLookup?: boolean;
};
/** Where a member currently has a socket open, within this space only. */
export type SeatRef = { sessionId: string; title: string };
export type Person = {
  userId: string;
  name: string;
  avatarHue: number;
  /** Chosen icon id, opaque to the server. Empty or unknown renders initials. */
  avatarIcon?: string;
  /** Chosen accessory id, opaque to the server. Empty or unknown draws nothing. */
  spectator: boolean;
  /** Seated by a signed link rather than by membership. Set by the server:
      a guest may pick any display name, a member's included. */
  guest?: boolean;
  /** Space standing. Absent in session payloads, which do not carry roles. */
  role?: SpaceRole;
  at?: SeatRef;
  /** False when this person opted out of throws in this room. Session payloads only. */
  acceptsThrows?: boolean;
};
/**
 * One kudo, exactly as the wire sends it. There is no count and no total here
 * on purpose: the epic forbids anything rankable, and a field the client could
 * sum is the first step towards a leaderboard.
 *
 * `fromUserId` and `toUserId` are not guaranteed to resolve against the space's
 * current roster — a kudo outlives the recipient leaving — so anything reading
 * them must have an answer for a userId it cannot name.
 */
export type Kudo = {
  id: string;
  fromUserId: string;
  toUserId: string;
  text: string;
  createdAt: string;
  /** The room it was given in, or "" for one given outside a session. */
  sessionId: string;
  /** Present only on a kudo to the viewer: whether they have yet to read it. */
  unread?: boolean;
  /** The recipient's one line back, absent when there is none. */
  answer?: string;
};

export type SpaceRole = "owner" | "member";
export type SpaceView = {
  slug: string;
  name: string;
  /** Whether joining needs the passcode. Visible to strangers so the gate knows. */
  protected: boolean;
  /** The passcode itself — only ever present for members. */
  passcode?: string;
  members?: Person[];
  sessions?: SessionSummary[];
  /** Whether the space is listed in its org's directory. Members only — a
      stranger at the door is not told whether the room is listed. Governs
      discovery, never entry: a listed space with a passcode still asks. */
  visibility?: "private" | "org";
  /** Present on create only: where the new space lives. */
  orgSlug?: string;
  /** The kinds a new session may use — retired kinds are omitted. Members only. */
  kinds?: string[];
  /** The same kinds with their display names; `plugin` marks one an install provides. */
  kindOptions?: { kind: string; display: string; plugin: boolean; icon_png?: string }[];
};
/**
 * A card template saved by a space. It is never joined to at vote time: a
 * session copies the cards it was created with into its own config, so editing
 * or deleting a deck leaves rooms already dealt from it untouched.
 */
export type Deck = {
  id: string;
  name: string;
  /** The deck's own cards. `?` and `coffee` are the server's and never here. */
  cards: string[];
  /** A deck whose cards are an order rather than numbers — no average. */
  ordinal: boolean;
  createdAt: string;
};

/** One space the caller belongs to, as listed on the landing page. */
export type Membership = {
  slug: string;
  name: string;
  /** The org segment of the space's URL — a slug alone no longer resolves. */
  orgSlug: string;
  protected: boolean;
  /** Rounds in the space that have not ended. */
  open?: number;
  /** Distinct people present across those rounds, by the presence window. */
  here?: number;
  /** A thank-you to you is unread here. Yes or no, never a count. */
  kudoWaiting?: boolean;
};
function isMembershipList(value: unknown): value is Membership[] {
  const slug = /^[a-z0-9]+(?:[a-z0-9-]*[a-z0-9])?$/;
  return Array.isArray(value) && value.every((space: Partial<Membership> | null) =>
    !!space && typeof space.slug === "string" && slug.test(space.slug) &&
    typeof space.orgSlug === "string" && slug.test(space.orgSlug) &&
    typeof space.name === "string" && typeof space.protected === "boolean" &&
    (space.open === undefined || Number.isFinite(space.open)) &&
    (space.here === undefined || Number.isFinite(space.here)) &&
    (space.kudoWaiting === undefined || typeof space.kudoWaiting === "boolean"),
  );
}

/**
 * One space in an org's directory.
 *
 * The list holds every org-visible space plus the ones the caller belongs to,
 * so a `private` row is always one they are already in. There is deliberately
 * no passcode here: this is a list of doors, not a room anyone has entered.
 */
export type OrgSpace = {
  slug: string;
  name: string;
  visibility: "private" | "org";
  /** Whether the door needs a passcode. Org visibility governs being listed,
      never being let in, so a listed space can still be locked. */
  protected: boolean;
  /** Whether the caller is already a member. */
  member: boolean;
  /* The fields below are present only when `member` is true: listing is not
     entry, so a space the caller has not joined names nobody and no room. */
  /** The caller's role in the space. */
  role?: "owner" | "member";
  /** Up to ten open rooms, newest first, computed as on the space page. `status` is the room's phase. */
  liveSessions?: {
    id: string;
    kind: string;
    kindDisplay: string;
    title: string;
    status: string;
    here: number;
    progress: SessionProgress | null;
  }[];
  /** Members, link holders excluded. */
  memberCount?: number;
  /** The first few members by name; the rest are in `memberCount`. */
  memberPreview?: { userId: string; name: string; avatarHue: number; avatarIcon: string }[];
  /** The most recently ended room, or null when none has ended. */
  lastSession?: { title: string; endedAt: string } | null;
};
/**
 * One page of an org's directory.
 *
 * `next` is an opaque cursor to hand back as `after`, absent once the list has
 * been read to its end. It is a position and not a page number, so a space
 * created or archived while somebody is reading cannot make the next page skip
 * a room or show one twice.
 */
export type OrgSpacePage = {
  spaces: OrgSpace[];
  next?: string;
};
/** One org the caller belongs to, as the switcher lists them. */
export type OrgMembership = {
  slug: string;
  name: string;
  role: "admin" | "member";
};
/** Live means open with somebody in it: the one definition the space page and the nav share. */
export const isLiveRoom = (s: Pick<SessionSummary, "endedAt" | "here">) => !s.endedAt && s.here > 0;

export type SessionSummary = {
  id: string;
  kind: string;
  /** The kind's display name, resolved in the space's org; the id when none. */
  kindDisplay?: string;
  title: string;
  createdAt: string;
  endedAt: string | null;
  canExport?: boolean;
  /** People with a socket open on this session right now. Always 0 once ended. */
  here: number;
  /**
   * The latest moment anything is recorded happening in the room, as an ISO
   * instant in UTC. An ended session reads its close. An open one reads the
   * latest of its creation, a story added, a standup entry edited, the turn
   * moving on, the facilitator's heartbeat and anyone's presence heartbeat.
   * Votes and saved estimates carry no timestamp, so they show up only
   * through the voter's own presence. Never null: creation is a floor.
   */
  lastActivityAt: string;
  /**
   * Up to five of the people `here` counts, facilitator first and then by
   * name. Only space members are named — a link guest is counted in `here`
   * but never appears — so `present.length` can be less than `here` even
   * below five. Always empty once ended. Avatar, role and spectator flag are
   * on the member with the same id.
   */
  present: PresentPerson[];
  /** Kind-specific progress, or null for a kind that reports none (a plugin kind). */
  progress: SessionProgress | null;
};
/** One named person in a live room, from the space roster. */
export type PresentPerson = { id: string; name: string; facilitator: boolean };
/**
 * How far a room has got. `kind` repeats the session's kind so this narrows
 * on its own.
 *
 * - poker: `settled` stories carry a saved estimate, of `total` stories.
 * - standup: `answered` people in the queue have written a non-blank "today"
 *   or "blockers", of `total` not skipped. "Yesterday" alone does not count:
 *   it is prefilled from the previous standup. A turn spoken aloud with nothing written is not
 *   recorded, which is why it is not called "spoke".
 */
export type SessionProgress =
  | { kind: "poker"; settled: number; total: number }
  | { kind: "core.retro"; notes: number; actions: number }
  | { kind: "standup"; answered: number; total: number };
export type HistogramRow = { value: string; count: number };
export type Results = {
  histogram: HistogramRow[];
  average?: number;
  median?: number;
  mode?: string;
  range?: string;
  consensus: boolean;
};
export type Story = {
  scopeRevision?: number;
  acceptedScopeRevision?: number | null;
  acceptedRoundVersion?: number | null;
  estimateProvenance?: "historical" | "facilitator-set" | "poker" | "story-total" | null;
  parentEstimateAnsweredRevision?: number | null;
  estimateNeedsReview?: boolean;
  draftsParked?: boolean;
  parentId?: string | null;
  planningRole?: "planning" | "proposed" | "context";
  contentRevision?: number;
  splitRevision?: number;
  dependencyRevision?: number;
  creationOperation?: string | null;
  removedAt?: string | null;
  isRemainder?: boolean;
  coverage?: "full" | "remainder" | "needs-review" | null;
  id: string;
  /** Ticket reference in the team's tracker; empty for an ad-hoc round. */
  ref: string;
  title: string;
  notes: string;
  position: number;
  estimate: string | null;
  status: "pending" | "voting" | "estimated";
  votedUserIds: string[];
  votes?: { userId: string; value: string }[];
  results?: Results;
};
export type ChildCreation = {
  parentId: string;
  title: string;
  notes?: string;
  ref?: string;
  operationId: string;
  expectedSplitRevision: number;
};
export type ChildAcknowledgment = { storyId: string; contentRevision: number; splitRevision: number };
export type SplitAdoption = {
  switchToChildren?: boolean;
  expectedRoundVersion?: number;
  expectedCurrentStoryId?: string;
  parentId: string;
  expectedRevision: number;
  expectedSplitRevision: number;
  children: Record<string, number>;
} & ({ coverage: "full"; remainderId?: never } | { coverage: "remainder"; remainderId: string });
export type ChildRemoval = {
  storyId: string; expectedRevision: number; expectedSplitRevision: number;
  expectedDependencyRevision?: number; affectedDependencies?: string[];
};
export type PlanningDependency = {
  id: string; parentId: string; blockerId: string; dependentId: string;
  reviewState: "planning" | "blocker-removed-review" | "dependent-removed-review" | "review-needed" | "retired";
  retiredAt: string | null;
};
export type DependencyProposal = {
  parentId: string; expectedRevision: number; expectedDependencyRevision: number;
  children: Record<string, number>;
  edges: { blockerId: string; dependentId: string }[];
  retireIds?: string[];
};
export type PokerState = {
  roundVersion?: number;
  dependencies?: PlanningDependency[];
  dependencyNotice?: "Planning dependency · Completion not checked";
  deck: { name: string; values: string[]; ordinal: boolean };
  /** When true, the last eligible vote opens the round. Default false. */
  autoReveal: boolean;
  /**
   * When true, a round waits for everyone who has been in this room rather
   * than only whoever is connected. It reveals nothing by itself.
   */
  openVoting: boolean;
  /** Decorative table effects. Default false. */
  antics?: boolean;
  currentStoryId: string | null;
  stories: Story[];
};
export type Envelope = {
  id: string;
  kind: string;
  title: string;
  phase: string;
  revealed: boolean;
  version: number;
  facilitatorId: string;
  facilitatorConnected: boolean;
  facilitatorOfflineSince?: string;
  endedAt: string | null;
  presence: string[];
  spaceSlug: string;
  /** The space's org. Empty for a link guest, along with spaceSlug. */
  orgSlug: string;
  participants: Person[];
  /** The facilitator's room switch for throws. Absent reads as on. */
  throwsEnabled?: boolean;
  serverTime: string;
  state: PokerState;
  /**
   * The room's ceremony is not currently running — its plugin is switched off.
   * The room and its history are intact and come back when it is switched on
   * again, so this is a state to render rather than an error to raise.
   */
  kindUnavailable?: boolean;
  /**
   * The install that provides this ceremony. Present for a plugin-owned kind
   * that is currently offered; the room frames `/plugin-ui/{name}/{version}`
   * from it. Absent for poker and standup.
   */
  plugin?: { name: string; version: string; bundle?: string; grants: string[] };
};

/**
 * The verb each action answers on. Most actions are transitions on the session
 * and take POST; the ones that are not say so here — standup/ready are upserts
 * (PUT), story and poker config are partial updates (PATCH). The server routes
 * on (verb, action) and answers 405 for the wrong one, so this table has to
 * match internal/session's registry.
 */
const actionVerbs: Record<string, string> = {
  standup: "PUT",
  ready: "PUT",
  story: "PATCH",
  config: "PATCH",
  mention: "PUT",
};

/**
 * What a kind's action may be called.
 *
 * An action name becomes a path segment, and an unscreened one is not a name
 * but a path *expression*: dot segments are resolved by the same URL parser
 * `fetch` uses, so a name of `../../../me` leaves the actions path entirely
 * and lands on `/api/me`. That matters because names do not all come from this
 * app — a plugin panel proposes one across the bridge — and the resulting
 * request carries the user's own cookie, is genuinely same-origin, and is
 * audited only while it stays under /api/sessions/{id}.
 *
 * Letters, digits, underscore and hyphen is what every registered action on
 * every kind is spelled with, so screening to that set costs nothing and
 * leaves no separator, no dot and no query or fragment introducer behind.
 *
 * Length is bounded as well as alphabet. A 60,000-character name is legal
 * against the alphabet alone and would go on to become a request URL; nothing
 * worse than a server 404 or 431 comes of it, but "an action name" is a short
 * identifier and a screen that says so is a screen that cannot be argued
 * about. The longest action any kind registers is well inside 64.
 */
const ACTION_NAME = /^[a-zA-Z0-9_-]{1,64}$/;

/** Whether a string is a plain action name rather than a path expression. */
export function isActionName(name: string): boolean {
  return ACTION_NAME.test(name);
}

/**
 * Every kind-specific write goes through one server route:
 * /api/sessions/{id}/actions/{name}, sent with the verb that action declares.
 * Core routes a kind does not own — close, reopen, spectator, facilitator, the
 * CSV export — are not actions and keep their own paths.
 *
 * The name is screened before it is a URL, and both segments are encoded
 * rather than interpolated. This is the construction site, so it holds the
 * rule whatever the caller did: a name that is not a plain action name never
 * becomes a request at all.
 */
export function action<T = unknown>(
  sessionId: string,
  name: string,
  body?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  if (!isActionName(name)) {
    return Promise.reject(new Error(`${JSON.stringify(name)} is not an action name`));
  }
  return api<T>(
    actionVerbs[name] ?? "POST",
    `/api/sessions/${encodeURIComponent(sessionId)}/actions/${encodeURIComponent(name)}`,
    body,
    extraHeaders,
  );
}

/** Shows an emote over the caller's seat. Not stored; 429 when sent too fast. */
/** A self emote, or a throw at `to`. */
export function sendEmote(sessionId: string, emote: SeatEmote, to?: string): Promise<void> {
  return apiNoContent("POST", `/api/sessions/${encodeURIComponent(sessionId)}/emote`, to ? { emote, to } : { emote });
}

/** Whether others may throw at you in this room. Writes only your own row. */
export function setThrowsEnabled(sessionId: string, enabled: boolean): Promise<void> {
  return api<void>("PUT", `/api/sessions/${encodeURIComponent(sessionId)}/throws`, { enabled });
}

export function setThrowPref(sessionId: string, acceptsThrows: boolean): Promise<void> {
  return apiNoContent("PUT", `/api/sessions/${encodeURIComponent(sessionId)}/throw-pref`, { acceptsThrows });
}
