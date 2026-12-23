import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ApiError, errorText, sendEmote, setThrowPref, setThrowsEnabled, type Person } from "../lib/api";
import type { SeatEmote } from "../lib/socket";
import { REACTION_TTL_MS, type ReactionFeed, type ReceivedReaction } from "../lib/useSession";
import { useMotionPreference } from "../lib/motionPreference";
import { useMediaQuery } from "../lib/ui";
import { motionReduced } from "../lib/motion";
import type { Disc, Head } from "../lib/motion/throw";
import { DISC, THROW_DT, addStill, advance, createWorld, paintAt } from "../lib/motion/still";
import { loadThrowEngine, throwEngine } from "../lib/motion/engine";
import { ThrowsContext, fullName, firstName, useThrows, type Throws } from "../lib/throws";
import { Avatar } from "./Avatar";
import { TableIcon } from "./TableIcon";

const PHRASE: Record<SeatEmote, string> = {
  "thumbs-up": "a thumbs up",
  party: "a party popper",
  laugh: "a laugh",
  thinking: "a thinking face",
  heart: "a heart",
};

const MUTED_KEY = "parley:throws:muted";
const OPTOUT_KEY = "parley:throws:optout";
const HINT_KEY = "parley:throws:hint";
/** Room-wide flights at once; extras are placed at rest. */
const MAX_FLIGHTS = 12;

/** A disc still in its flight: not landed, whether in the air or knocked free before it landed (#1526). */
const inFlight = (d: { landed: boolean; dead: boolean }) => !d.landed && !d.dead;

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage refused: the choice lasts for this page */
  }
};


/**
 * Throws for one room: who is muted on this device, your own opt-out, sending,
 * and the reactions the stage draws. `reactions` comes from useSession: a feed
 * only the stage subscribes to, so an emote re-renders the stage and nothing else.
 */
export function ThrowsProvider({ sessionId, meId, people, reactions, live, present = false, throwsOn = true, canSwitch = false, announceOthers = false, setAnnounceOthers, children }: {
  sessionId: string;
  meId: string;
  people: Person[];
  reactions: ReactionFeed | ReceivedReaction[];
  live: boolean;
  present?: boolean;
  throwsOn?: boolean;
  canSwitch?: boolean;
  announceOthers?: boolean;
  setAnnounceOthers?: (on: boolean) => void;
  children: ReactNode;
}) {
  const [muted, setMuted] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(read(MUTED_KEY) ?? "[]") as string[]);
    } catch {
      return new Set();
    }
  });
  const [lastEmote, setLastEmote] = useState<SeatEmote | null>(null);
  // Fetched while the room settles, not on the first throw; reduced motion never needs it.
  const { reduced } = useMotionPreference();
  useEffect(() => {
    if (throwsOn && !reduced) void loadThrowEngine();
  }, [throwsOn, reduced]);
  // Confirmations go straight to the stage's queue, never through state a render could coalesce.
  const speaker = useRef<((text: string) => void) | null>(null);
  const confirm = useCallback((text: string) => speaker.current?.(text), []);
  const listen = useCallback((say: ((text: string) => void) | null) => {
    speaker.current = say;
  }, []);
  const byId = useMemo(() => new Map(people.map((p) => [p.userId, p])), [people]);
  const mine = byId.get(meId);
  // The device default is per person: another account on this browser never inherits it.
  const optKey = `${OPTOUT_KEY}:${meId}`;
  const optedOut = mine ? mine.acceptsThrows === false : read(optKey) === "1";

  const setOptedOut = useCallback((on: boolean) => {
    write(optKey, on ? "1" : "0");
    setThrowPref(sessionId, !on).catch(() => confirm("Couldn't change that. Try again."));
  }, [sessionId, optKey, confirm]);
  // A room you have not seen on this device starts from your device default.
  // Opting out is the only explicit server value (the default is to accept),
  // so a stored opt-in never undoes it, and a room is initialized here once.
  const seated = !!mine && live;
  useEffect(() => {
    if (!seated) return;
    const initKey = `${optKey}:${sessionId}`;
    if (read(initKey)) return;
    write(initKey, "1");
    if (read(optKey) === "1" && !optedOut) setThrowPref(sessionId, false).catch(() => {});
    // Once per room and seat; later changes come from the toggle itself.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seated, sessionId]);

  const setThrowsOn = useCallback((on: boolean) => {
    setThrowsEnabled(sessionId, on).catch(() => confirm("Couldn't change that. Try again."));
  }, [sessionId, confirm]);

  const toggleMute = useCallback((id: string) => {
    setMuted((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      write(MUTED_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  const send = useCallback(async (to: string, emote: SeatEmote) => {
    try {
      await sendEmote(sessionId, emote, to === meId ? undefined : to);
      setLastEmote(emote);
      const who = byId.get(to)?.name ?? "them";
      confirm(to === meId ? `You reacted with ${PHRASE[emote]}.` : `You threw ${PHRASE[emote]} at ${who}.`);
      return null;
    } catch (e) {
      if (!(e instanceof ApiError)) return errorText(e);
      const first = firstName(byId.get(to)?.name ?? "They");
      const wait = e.retryAfter ? ` Again in ${e.retryAfter}s.` : "";
      if (e.status === 429) {
        const limit = (e.body as { limit?: string } | undefined)?.limit;
        if (limit === "pair") return `That's plenty for ${first}.${wait}`;
        if (limit === "target") return `${first} is getting a lot right now.`;
        if (limit === "room") return "The room is busy.";
        return `Easy.${wait}`;
      }
      if (e.status === 403) {
        const why = (e.body as { error?: string } | undefined)?.error;
        if (why === "take a seat to throw") return "Take a seat to throw.";
        if (why === "throws are off in this room") return "Throws are off in this room.";
        return `${first} isn't taking throws.`;
      }
      if (e.status === 404) return `${first} isn't here.`;
      return errorText(e);
    }
  }, [sessionId, meId, byId, confirm]);

  const value = useMemo<Throws>(() => ({
    meId, people: byId, interactive: live && !present, muted, toggleMute, optedOut, setOptedOut, throwsOn, canSwitch, setThrowsOn, announceOthers, setAnnounceOthers, lastEmote, send, listen,
  }), [meId, byId, live, present, muted, toggleMute, optedOut, setOptedOut, throwsOn, canSwitch, setThrowsOn, announceOthers, setAnnounceOthers, lastEmote, send, listen]);
  const feed = useMemo<ReactionFeed>(() => (Array.isArray(reactions) ? { get: () => reactions, subscribe: () => () => {} } : reactions), [reactions]);

  return (
    <ThrowsContext.Provider value={value}>
      {children}
      <ReactionStage key={sessionId} present={present} feed={feed} />
    </ThrowsContext.Provider>
  );
}

/** Touch has no hover: one dismissible line under the table says how to throw, once per device. */
export function TouchHint() {
  const touch = useMediaQuery("(hover: none)");
  const [seen, setSeen] = useState(() => read(HINT_KEY) === "1");
  if (!useThrows()?.interactive || !touch || seen) return null;
  return (
    <p data-throw-hint="">
      Tap a face to throw something at them. Tap yourself to react.
      <button type="button" onClick={() => { write(HINT_KEY, "1"); setSeen(true); }}>Got it</button>
    </p>
  );
}

const anchorOf = (id: string) => {
  for (const el of document.querySelectorAll<HTMLElement>(`[data-throw-anchor=${JSON.stringify(id)}]`)) {
    const r = el.getBoundingClientRect();
    if (r.width > 0) return { el, r };
  }
  return null;
};

/**
 * A head in viewport space. Flight and rest are clipped at the felt's rail
 * on every side, the fall at the rail's top; a felt may cap its columns. A
 * flight with no room for an arc under the top rail may rise over it, up to
 * `sky`: the lowest edge of what sits above the felt (the top bar, a header,
 * the strip over the table), so it never paints over any of it. Phones (the
 * 760px breakpoint, where seats sit in a grid) get no sky: flights stay under
 * the felt's clip there, which the burst sweeps prove.
 */
function measure(at: ReturnType<typeof anchorOf>, cache: Cache): (Head & { felt: DOMRect | null; rail: number }) | null {
  if (!at) return null;
  const { el, r } = at;
  const feltEl = el.closest<HTMLElement>("[data-felt]");
  const felt = feltEl ? feltEl.getBoundingClientRect() : null;
  // Rail, cap and sky are kept per felt until the layout changes, and re-read while the felt itself animates.
  const kept = feltEl && !feltEl.getAnimations?.().length ? cache.felts.get(feltEl) : undefined;
  const { rail, cap, sky } = kept ?? feltStatics(feltEl, felt);
  if (feltEl && !kept) cache.felts.set(feltEl, { rail, cap, sky });
  const fall = felt ? felt.bottom - rail : innerHeight;
  return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, r: r.width / 2, w: felt ? felt.left + felt.right : innerWidth, fall, top: felt ? felt.top + rail : 0, cap, xmin: felt ? felt.left + rail : 0, xmax: felt ? felt.right - rail : innerWidth, sky, rail, felt };
}

function feltStatics(feltEl: HTMLElement | null, felt: DOMRect | null) {
  // The rail's depth is the felt's --tt-rail (the inset band its box-shadow draws).
  const cs = feltEl ? getComputedStyle(feltEl) : null;
  const rail = cs ? parseFloat(cs.getPropertyValue("--tt-rail")) || 0 : 0;
  // A layout with little headroom over its first row caps its columns (--tt-throw-cap).
  const cap = cs ? parseInt(cs.getPropertyValue("--tt-throw-cap")) || undefined : undefined;
  let sky: number | undefined;
  if (feltEl && felt && innerWidth > 760) {
    // The top bar, and everything that comes before the felt or any box holding it (a header, a strip, a button
    // row; not only the nearest, which may be an empty live region), wherever it ends above the felt.
    const ends = [document.querySelector("[data-top]")];
    for (let e: Element | null = feltEl; e; e = e.parentElement) for (let p = e.previousElementSibling; p; p = p.previousElementSibling) ends.push(p);
    sky = 0;
    for (const e of ends) { const b = e?.getBoundingClientRect().bottom ?? 0; if (b <= felt.top) sky = Math.max(sky, b); }
  }
  return { rail, cap, sky };
}

/** What outlives a frame: each head's anchor element, and each felt's rail, cap and sky. Dropped on layout changes. */
const layoutCache = () => ({ els: new Map<string, HTMLElement>(), felts: new Map<HTMLElement, { rail: number; cap?: number; sky?: number }>() });
type Cache = ReturnType<typeof layoutCache>;

/**
 * One frame's layout reads: each head's rect read once, however many discs or events ask. A head's rect is read
 * every frame (a FLIP, a drop or a growing row moves it with no event to say so); the query that finds it and the
 * felt's computed style and sky walk come from the cache.
 */
function frameReader(cache: Cache = layoutCache()) {
  const anchors = new Map<string, ReturnType<typeof anchorOf>>();
  const heads = new Map<string, ReturnType<typeof measure>>();
  const anchor = (id: string) => {
    if (anchors.has(id)) return anchors.get(id)!;
    const el = cache.els.get(id);
    let at: ReturnType<typeof anchorOf> = null;
    if (el?.isConnected) { const r = el.getBoundingClientRect(); if (r.width > 0) at = { el, r }; }
    at ??= anchorOf(id);
    if (at) cache.els.set(id, at.el);
    else cache.els.delete(id);
    anchors.set(id, at);
    return at;
  };
  return {
    anchor,
    measure: (id: string) => {
      if (!heads.has(id)) heads.set(id, measure(anchor(id), cache));
      return heads.get(id)!;
    },
  };
}
type Reader = ReturnType<typeof frameReader>;

/** A finite animation running in a felt (a FLIP, a seat drop, the row growing): heads may move with no event. */
const feltMoving = () =>
  [...document.querySelectorAll("[data-felt]")].some((f) => f.getAnimations?.({ subtree: true }).some((a) => a.playState === "running" && a.effect?.getComputedTiming().iterations !== Infinity));

/** Steps a stopped loop did not run, counted toward each landed disc's hold. */
const skipSteps = (discs: Disc[], n: number) => {
  for (const d of discs) if (d.landed && d.mode !== "free") d.sleepN += n;
};

type Fx = { id: string; kind: "squash" | "kick" | "ring"; t0: number; amt: number; dir: number };
const springX = (t: number) => Math.exp(-9 * t) * Math.cos(25.4 * t);
const clamp = (v: number, a: number, z: number) => Math.max(a, Math.min(z, v));

const unstyle = (face: HTMLElement) => {
  face.style.transform = face.style.outline = "";
};

const paint = (el: HTMLElement, d: Disc, a: number) => {
  const at = paintAt(d, a);
  el.style.transform = `translate(${at.x - DISC / 2}px, ${at.y - DISC / 2}px) rotate(${at.ang}deg) scale(${d.sc})`;
  el.style.opacity = String(d.op);
};

type Shown = { disc: Disc; emote: SeatEmote; chip: Person | null; back: boolean };

/**
 * The room's one reaction stage, over the seats, keyed by event id and never
 * by seat: a seat remounting cannot cut a disc off or replay it. Reactions
 * already received when it mounts are not run again.
 */
export function ReactionStage({ present = false, feed }: { present?: boolean; feed: ReactionFeed }) {
  const t = useThrows();
  const { reduced, calm } = useMotionPreference();
  const reactions = useSyncExternalStore(feed.subscribe, feed.get);
  const seen = useRef<Set<string> | null>(null);
  if (!seen.current) seen.current = new Set(reactions.map((r) => r.id));
  const world = useRef(createWorld());
  const [shown, setShown] = useState<Shown[]>([]);
  const els = useRef(new Map<string, HTMLElement>());
  const front = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const fx = useRef<Fx[]>([]);
  const heads = useRef(new Map<Disc, { cx: number; cy: number }>());
  const [announce, setAnnounce] = useState("");
  const queue = useRef<ReceivedReaction[]>([]);
  const nextSay = useRef(0);
  const sayTimer = useRef(0);
  const raf = useRef(0);
  const clock = useRef({ last: 0, acc: 0 });
  const layout = useRef(layoutCache());
  /** When the loop stopped at rest, and the timer that wakes it for the next hold to end. */
  const restAt = useRef(0);
  const restTimer = useRef(0);
  /** How far between the last two steps the loop last painted. */
  const blend = useRef(1);
  const fxTouched = useRef(new Set<string>());
  /** Discs whose landing already squashed and rang: a remounted span never replays it. */
  const landed = useRef(new Set<string>());
  const live = useRef(t);
  live.current = t;

  // One ordered queue of sentences that always drains: each empties the region,
  // then fills it a beat later (so a sentence identical to the last is still
  // read), and holds it before the next. Only the newest waiting confirmation
  // of your own action is kept, a sentence waiting over 3s is dropped as stale,
  // and one about others is checked again right before it is written.
  type Line = { text: string; kind: "confirm" | "you" | "others"; at: number };
  const lines = useRef<Line[]>([]);
  const writing = useRef(0);
  const sayable = (l: Line) => Date.now() - l.at <= 3000 && (l.kind !== "others" || !!live.current?.announceOthers);
  const drain = useCallback(function drain() {
    if (writing.current) return;
    let next = lines.current.shift();
    while (next && !sayable(next)) next = lines.current.shift();
    if (!next) return;
    const line = next;
    setAnnounce("");
    writing.current = window.setTimeout(() => {
      if (sayable(line)) setAnnounce(line.text);
      writing.current = window.setTimeout(() => {
        writing.current = 0;
        drain();
      }, 500);
    }, 50);
  }, []);
  const say = useCallback((text: string, kind: Line["kind"]) => {
    if (kind === "confirm") lines.current = lines.current.filter((l) => l.kind !== "confirm");
    lines.current.push({ text, kind, at: Date.now() });
    drain();
  }, [drain]);
  useEffect(() => () => clearTimeout(writing.current), []);

  // Your own actions are said as they settle, never throttled.
  const listen = t?.listen;
  useEffect(() => {
    if (!listen || present) return;
    listen((text) => say(text, "confirm"));
    return () => listen(null);
  }, [listen, present, say]);

  const flush = useCallback(() => {
    sayTimer.current = 0;
    const me = live.current?.meId;
    const q = queue.current.splice(0);
    if (!q.length) return;
    nextSay.current = Date.now() + 3000;
    const name = (id: string) => fullName(live.current, id);
    const sentence = (batch: ReceivedReaction[]) => {
      const who = [...new Set(batch.map((e) => e.from))].map(name);
      const names = who.length < 3 ? who.join(" and ") : `${who.length} people`;
      const one = batch[0];
      return batch.length === 1
        ? `${who[0]} ${one.from === one.to ? "reacted with" : "threw"} ${PHRASE[one.emote]}${one.from === one.to ? "" : ` at ${one.to === me ? "you" : name(one.to)}`}.`
        : `${names} threw ${batch.length} things${batch.every((e) => e.to === me) ? " at you" : ""}.`;
    };
    // Throws at you, then everyone else's: the second is said only while the setting is on.
    const atMe = q.filter((e) => e.to === me), others = q.filter((e) => e.to !== me);
    if (atMe.length) say(sentence(atMe), "you");
    if (others.length) say(sentence(others), "others");
  }, [say]);

  // New reactions wait here until their seats are on screen: a roster that has
  // not committed yet (a catch-up after a reconnect) never drops or places one.
  const pending = useRef<ReceivedReaction[]>([]);
  /** Events that waited on the engine load: not aged out by REACTION_TTL_MS until it settles. */
  const waited = useRef(new WeakSet<ReceivedReaction>());
  /** One callback on the load in flight, not one per waiting event per frame. */
  const kicking = useRef(false);
  const alive = useRef(true);
  const spawnRef = useRef<(frame: Reader) => Shown[]>(() => []);
  spawnRef.current = (frame) => {
    const cur = live.current;
    const added: Shown[] = [];
    if (!cur) return added;
    pending.current = pending.current.filter((r) => {
      const still = reduced || motionReduced();
      // A moving disc waits for the engine; throws switched off meanwhile cancel it, self reactions still show.
      const engine = throwEngine.mod;
      if (!still && !engine && !throwEngine.failed) {
        if (cur.throwsOn === false && r.from !== r.to) return false;
        waited.current.add(r);
        if (!kicking.current) {
          kicking.current = true;
          void loadThrowEngine().then(() => {
            kicking.current = false;
            wakeRef.current();
          });
        }
        return true;
      }
      // Past its lifetime an event is dropped, however late its seat arrives. One that waited on the engine ages from its arrival.
      const born = waited.current.has(r) ? Math.max(r.at, throwEngine.settledAt) : r.at;
      if (Date.now() - born > REACTION_TTL_MS) return false;
      const head = frame.measure(r.to), sender = frame.measure(r.from), from = sender ?? head;
      // Only a missing target is waited for; a thrower with no seat is placed now.
      if (!head || !from) return true;
      const mine = r.from === cur.meId;
      const involvesMe = mine || r.to === cur.meId;
      const flights = world.current.discs.filter((d) => d.mode === "air" && !d.landed).length;
      // Reduced motion is shown whole in its slot, held, then gone; Calm (not you), overflow and a thrower with no seat on
      // screen land asleep and roll off like the rest.
      const how = still || !engine ? "still" : (calm && !involvesMe) || flights >= MAX_FLIGHTS || (!sender && r.from !== r.to) ? "place" : "fly";
      const ev = { id: r.id, from: r.from, to: r.to, emote: r.emote };
      const disc = how === "still" ? addStill(world.current, ev, head) : engine!.addDisc(world.current, ev, head, from, how);
      heads.current.set(disc, { cx: head.cx, cy: head.cy });
      if (how === "fly" && r.from !== r.to) fx.current.push({ id: r.from, kind: "kick", t0: performance.now(), amt: 0, dir: Math.sign(disc.vx) || 1 });
      added.push({ disc, emote: r.emote, chip: how === "still" && r.from !== r.to ? cur.people.get(r.from) ?? null : null, back: false });
      return false;
    });
    return added;
  };

  const reducedNow = useRef(reduced);
  useEffect(() => {
    reducedNow.current = reduced;
  }, [reduced]);
  const loop = useCallback(function loop() {
    raf.current = 0;
    const w = world.current;
    const now = performance.now();
    // Every layout read of the frame happens here, once per head, before any write; none while the layout holds.
    const reader = frameReader(layout.current);
    const anchor = reader.anchor;
    // Events still waiting for a seat to commit start here, from the same reads.
    const spawned = pending.current.length ? spawnRef.current(reader) : [];
    let felt: { f: DOMRect; k: number; fall: number } | null = null;
    // Heads move with scroll and layout: carry each disc with its head.
    for (const d of w.discs) {
      const m = reader.measure(d.to);
      const was = heads.current.get(d);
      if (!m) continue;
      if (was && d.mode !== "free") { const dx = m.cx - was.cx, dy = m.cy - was.cy; d.x += dx; d.px += dx; d.y += dy; d.py += dy; }
      heads.current.set(d, { cx: m.cx, cy: m.cy });
      Object.assign(d.head, { cx: m.cx, cy: m.cy, r: m.r, w: m.w, fall: m.fall, top: m.top, cap: m.cap, xmin: m.xmin, xmax: m.xmax, sky: m.sky });
      if (m.felt) felt = { f: m.felt, k: m.rail, fall: m.fall };
    }
    for (const id of fx.current.map((f) => f.id).concat([...fxTouched.current])) anchor(id);
    if (felt) {
      const { f, k, fall } = felt;
      // A flight arcs over the page (#1526): while one is in the air the top of the clip lifts to the viewport's;
      // the sides stay at the rails, and what has landed rests and rolls under the rail.
      // In flight the clip opens to the page top; after, it closes no lower than the highest live disc, so none pops (#1526).
      const flying = w.discs.some(inFlight);
      const top = flying ? 0 : Math.max(0, Math.min(f.top + k, ...w.discs.filter((d) => !d.dead).map((d) => d.y - DISC)));
      if (front.current) front.current.style.clipPath = `inset(${top}px ${innerWidth - f.right + k}px ${innerHeight - f.bottom + k}px ${f.left + k}px)`;
      if (back.current) back.current.style.clipPath = `inset(${f.top + k}px ${innerWidth - f.right + k}px ${Math.max(0, innerHeight - fall)}px ${f.left + k}px)`;
    }
    // Fixed 60Hz steps whatever the display rate, painted between the last two.
    const a = (blend.current = advance(w, clock.current, now, throwEngine.mod?.stepWorld));
    let gone = false, fell = false;
    for (const d of [...heads.current.keys()]) if (!w.discs.includes(d)) { heads.current.delete(d); landed.current.delete(d.id); gone = true; }
    for (const d of w.discs) {
      const el = els.current.get(d.id);
      if (d.hit && el && !landed.current.has(d.id)) {
        landed.current.add(d.id);
        const speaking = anchor(d.to)?.el.closest('[data-st="speaking"]');
        if (!speaking) fx.current.push({ id: d.to, kind: "squash", t0: now, amt: throwEngine.mod!.squashFor(d.hit.speed), dir: Math.sign(d.hit.vx) });
        if (d.to === live.current?.meId && d.from !== d.to) {
          fx.current.push({ id: d.to, kind: "ring", t0: now, amt: 0, dir: 0 });
          if (!reducedNow.current && "vibrate" in navigator) try { navigator.vibrate(12); } catch { /* not allowed */ }
        }
      }
      if (!el) continue;
      // Free-falling: the same disc, painted on the back layer that ends at the rail.
      if (d.mode === "free" && el.parentElement !== back.current) fell = true;
      paint(el, d, a);
    }
    // Avatar springs: impulses add, then both axes clamp both ways.
    const per = new Map<string, { tx: number; sx: number; sy: number; ring: number }>();
    fx.current = fx.current.filter((f) => {
      const s = (now - f.t0) / 1000, o = per.get(f.id) ?? { tx: 0, sx: 0, sy: 0, ring: 0 };
      per.set(f.id, o);
      if (f.kind === "squash") { if (s > 0.9) return false; const x = springX(s); o.sy -= f.amt * x; o.sx += f.amt * 0.6 * x; o.tx -= ((f.dir * 6 * f.amt) / 0.17) * x; }
      else if (f.kind === "kick") { if (s > 0.7) return false; o.tx -= f.dir * 4 * springX(s); }
      else { if (s > 1) return false; const k = s / 0.16; o.ring = Math.max(o.ring, k * Math.exp(1 - k)); }
      return true;
    });
    for (const id of new Set([...per.keys(), ...fxTouched.current])) {
      const face = (anchor(id)?.el.firstElementChild as HTMLElement | null) ?? null;
      const o = per.get(id);
      // Only faces with a live spring are held: one that ended, or was
      // replaced by a new node (a reconnect), is cleared and let go.
      const held = faces.current.get(id);
      if (held && (held !== face || !o)) {
        unstyle(held);
        faces.current.delete(id);
      }
      if (!face || !o) continue;
      faces.current.set(id, face);
      face.style.transform = `translateX(${clamp(o.tx, -7, 7)}px) scale(${1 + clamp(o.sx, -0.1, 0.1)}, ${1 + clamp(o.sy, -0.14, 0.14)})`;
      face.style.outline = o.ring ? `${3 + 7 * o.ring}px solid var(--tt-signal)` : "";
    }
    fxTouched.current = new Set(per.keys());
    if (gone || fell) setShown((s) => s.filter((x) => w.discs.includes(x.disc)).map((x) => (x.disc.mode === "free" && !x.back ? { ...x, back: true } : x)));
    if (spawned.length) setShown((s) => [...s, ...spawned]);
    // Every disc asleep in Planck, with nothing else moving: the loop stops until its hold ends, a throw or a layout change.
    const resting = w.discs.length > 0 && !fx.current.length && !pending.current.length && w.discs.every((d) => d.asleep) && !feltMoving();
    if (resting) {
      clock.current.last = 0;
      restAt.current = now;
      restTimer.current = window.setTimeout(() => wakeRef.current(), Math.max(0, Math.min(...w.discs.map((d) => d.hold - d.sleepN * THROW_DT))));
    } else if (w.discs.length || fx.current.length || pending.current.length) raf.current = requestAnimationFrame(loop);
    else clock.current.last = 0;
  }, []);
  const loopRef = useRef(loop);
  loopRef.current = loop;
  /** Restarts a stopped loop. Steps skipped at rest count toward each landed disc's hold, so it still leaves on time. */
  const wake = useCallback(() => {
    clearTimeout(restTimer.current);
    restTimer.current = 0;
    if (restAt.current) {
      const skipped = Math.floor((performance.now() - restAt.current) / THROW_DT);
      restAt.current = 0;
      skipSteps(world.current.discs, skipped);
    }
    if (alive.current && !raf.current && (world.current.discs.length || pending.current.length || fx.current.length)) raf.current = requestAnimationFrame(loopRef.current);
  }, []);
  const wakeRef = useRef(wake);

  // Layout is read once and kept: scroll, resize and DOM changes drop it and wake a resting loop, so discs follow their heads.
  useEffect(() => {
    const stale = () => {
      layout.current = layoutCache();
      wakeRef.current();
    };
    const mo = new MutationObserver(stale);
    mo.observe(document.body, { childList: true, subtree: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(stale);
    ro?.observe(document.body);
    addEventListener("scroll", stale, { capture: true, passive: true });
    addEventListener("resize", stale);
    // A slide, drop or grow starting or ending: re-read, and wake a resting loop so its discs ride along.
    const motion = ["animationstart", "animationend", "animationcancel", "transitionrun", "transitionend", "transitioncancel"];
    for (const type of motion) document.addEventListener(type, stale, true);
    return () => {
      for (const type of motion) document.removeEventListener(type, stale, true);
      mo.disconnect();
      ro?.disconnect();
      removeEventListener("scroll", stale, { capture: true });
      removeEventListener("resize", stale);
    };
  }, []);

  // Leaving the room (unmount, or a room switch remounting the stage) stops
  // the loop and clears every spring it wrote: a reused avatar never freezes.
  const faces = useRef(new Map<string, HTMLElement>());
  useLayoutEffect(() => {
    alive.current = true;
    const held = faces.current;
    return () => {
      alive.current = false;
      cancelAnimationFrame(raf.current);
      clearTimeout(restTimer.current);
      held.forEach(unstyle);
    };
  }, []);

  // New reactions start a disc each. Fixed 60Hz steps; rAF paints.
  useLayoutEffect(() => {
    const cur = live.current;
    if (!cur) return;
    for (const r of reactions) {
      if (seen.current!.has(r.id)) continue;
      seen.current!.add(r.id);
      // The shared screen follows the server's reading on the frame: what it accepted while throws
      // were off is dropped for good; discs already flying finish. The room still shows self reactions.
      if (present && r.throwsOn === false) continue;
      const mine = r.from === cur.meId;
      // Muted: dropped on this device before anything is drawn or said.
      if (!mine && cur.muted.has(r.from)) continue;
      // At you always; anyone else's only with the announce-others setting on.
      if (!present && !mine && (r.to === cur.meId ? r.from !== r.to : cur.announceOthers)) {
        queue.current.push(r);
        if (!sayTimer.current) sayTimer.current = window.setTimeout(flush, Math.max(1200, nextSay.current - Date.now()));
      }
      pending.current.push(r);
    }
    const added = spawnRef.current(frameReader(layout.current));
    if (added.length) setShown((s) => [...s, ...added]);
    if (added.length || pending.current.length) wakeRef.current();
  }, [reactions, reduced, calm, present, flush]);

  useEffect(() => () => clearTimeout(sayTimer.current), []);

  const disc = (s: Shown) => (
    <span
      key={s.disc.id}
      data-reaction={s.disc.id}
      data-still={s.disc.mode === "still" || undefined}
      data-placed={(s.disc.landed && !s.disc.hit) || undefined}
      aria-hidden="true"
      // Transform and opacity stay out of React: a re-render must never write a
      // position the loop has not painted. A new span (a new disc, or the move to
      // the fall layer) starts where the loop last painted it, angle included.
      ref={(el) => {
        if (!el) return void els.current.delete(s.disc.id);
        els.current.set(s.disc.id, el);
        if (!el.style.transform) paint(el, s.disc, blend.current);
      }}
    >
      <TableIcon name={s.emote} />
      {s.chip && <span data-reaction-from=""><Avatar name={s.chip.name} hue={s.chip.avatarHue} icon={s.chip.avatarIcon} size="xs" decorative /></span>}
    </span>
  );
  return (
    <>
      {/* Falling discs pass behind seats, labels and cards; arcs and rests paint in front. */}
      <div ref={back} data-reaction-stage="back" aria-hidden="true">{shown.filter((s) => s.back).map(disc)}</div>
      <div ref={front} data-reaction-stage="front" aria-hidden="true">{shown.filter((s) => !s.back).map(disc)}</div>
      {!present && <div className="sr-only" role="status" aria-live="polite" data-testid="throw-announcer">{announce}</div>}
    </>
  );
}
