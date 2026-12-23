import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Burst } from "../../components/Table";
import { RingMark } from "../../pages/StandupRoom";
import { playArrival, playEstimateStamp, playSquaring } from "../fanMotion";
import { FRAME_MS, batonFlight, fallFrames, riseFrames, slideIn, slideOff, springKick, springSettle } from "./baton";
import { SINK_DT, makeSink, sinkAtRest, stepSink } from "./gravity";
import { measureKick, measurePileOn } from "./measure";
import { CARD_DEAL_MS, CARD_HOP_MS, CARD_WOBBLE_MS, planDropIn, planKick, planPileOn } from "./plan";
import { BOOT_PX, EMOJI_RADIUS, playKick, playPileOn } from "./play";
import { sampleSpring } from "./spring";
import { WEED_DT, bumpyGround, gusts, makeWeed, stepWeed, weedRadius } from "./tumbleweed";

// One story per shared motion primitive, on real felt, so a before/after
// capture of any of them is one URL (see SWEEP.md). Each plays on load and on
// Replay. The Reduced stories show what reduced motion leaves: the end state.

const label: CSSProperties = { font: "600 var(--tt-t-small) var(--tt-font-sans)", color: "var(--tt-ink)" };
const note: CSSProperties = { font: "400 var(--tt-t-small) var(--tt-font-sans)", color: "var(--tt-ink-soft)", margin: 0 };
const felt: CSSProperties = {
  position: "relative", height: 320, padding: "var(--tt-s10)", display: "flex", alignItems: "flex-end",
  justifyContent: "space-around", overflow: "hidden",
};
const button: CSSProperties = {
  justifySelf: "start", height: 36, padding: "0 14px", border: 0, borderRadius: "var(--tt-r-control)",
  background: "var(--tt-sunken)", color: "var(--tt-ink)", font: "600 var(--tt-t-ui) var(--tt-font-sans)",
};
const layer: CSSProperties = { position: "absolute", inset: 0, pointerEvents: "none" };

function Card({ face, style, ...rest }: { face?: string; style?: CSSProperties; [data: `data-${string}`]: string }) {
  return (
    <div {...rest} role="img" aria-label={face ? `Card showing ${face}` : "Face-down card"} style={{
      width: 46, aspectRatio: "46 / 64", flex: "none", borderRadius: 46 * 0.17, display: "grid", placeItems: "center",
      background: face ? "var(--tt-card-face)" : "var(--tt-card-back)", color: "var(--tt-card-ink)",
      boxShadow: "var(--tt-shadow-card-play)", font: "700 var(--tt-t-heading) var(--tt-font-display)", ...style,
    }}>{face}</div>
  );
}

function Seat({ name, ...rest }: { name: string; [data: `data-${string}`]: string }) {
  return (
    <div {...rest} role="img" aria-label={`${name}'s seat`} style={{ display: "grid", justifyItems: "center", gap: 4, flex: "none" }}>
      <div data-avatar="" style={{
        width: 56, height: 56, borderRadius: "var(--tt-r-round)", background: "var(--tt-signal)", boxShadow: "var(--tt-seat-ring)",
        color: "var(--tt-signal-on)", display: "grid", placeItems: "center", font: "700 var(--tt-t-ui) var(--tt-font-sans)",
      }}>{name.slice(0, 2).toUpperCase()}</div>
      <span style={note}>{name}</span>
    </div>
  );
}

const all = (stage: HTMLElement, sel: string) => [...stage.querySelectorAll<HTMLElement>(sel)];

/** Plays sampled values back one per 60 Hz frame, linear, as the product does. */
function frames(el: HTMLElement, values: number[], at: (v: number) => string, prop = "transform") {
  el.animate(values.map((v) => ({ [prop]: at(v) })), { duration: (values.length - 1) * FRAME_MS, easing: "linear" });
}

/** Restarts a CSS keyframe animation the way the table sets it: inline. */
function css(el: HTMLElement, animation: string, vars: Record<string, string> = {}) {
  el.style.animation = "none";
  void el.offsetWidth;
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
  el.style.animation = animation;
}

/** A fixed-step loop on rAF, the shape Table and Tumbleweed use; returns a stop. */
function simulate(dt: number, step: () => boolean): () => void {
  const clock = { acc: 0, last: null as number | null, raf: 0 };
  const frame = (now: number) => {
    clock.acc += clock.last === null ? 0 : Math.min(0.1, (now - clock.last) / 1000);
    clock.last = now;
    for (; clock.acc >= dt; clock.acc -= dt) if (!step()) return;
    clock.raf = requestAnimationFrame(frame);
  };
  clock.raf = requestAnimationFrame(frame);
  return () => cancelAnimationFrame(clock.raf);
}

type Run = (stage: HTMLElement) => (() => void) | void;
type Primitive = { title: string; text: string; reducedText?: string; scene: ReactNode; run: Run; rest?: Run };

/** The standup ring mark, stepped one turn every 900 ms. */
function Ring({ reduced }: { reduced?: boolean }) {
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    if (reduced) return;
    const id = setInterval(() => setTurn((t) => (t + 1) % 5), 900);
    return () => clearInterval(id);
  }, [reduced]);
  return <div data-ring="" style={{ width: 120, color: "var(--tt-card-face)" }}><style>{"[data-ring] svg{display:block;width:120px;height:120px}"}</style><RingMark turn={turn} seats={5} /></div>;
}

/** One high-five burst, remounted after Demo clears inline animations on load. */
function BurstOnce() {
  const [round, setRound] = useState(0);
  useEffect(() => setRound(1), []);
  return <Burst key={round} pair={0} beat={0} at={{ x: 0, y: 60 }} />;
}

function Demo({ p, reduced }: { p: Primitive; reduced: boolean }) {
  const stage = useRef<HTMLDivElement>(null);
  const stop = useRef<(() => void) | void>(undefined);
  const replay = () => {
    const el = stage.current;
    if (!el) return;
    stop.current?.();
    for (const a of el.getAnimations({ subtree: true })) a.cancel();
    for (const n of all(el, "[style]")) n.style.animation = "";
    stop.current = (reduced ? p.rest : p.run)?.(el);
  };
  useEffect(() => {
    replay();
    return () => stop.current?.();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div style={{ display: "grid", gap: "var(--tt-s3)", maxWidth: 560 }}>
      <span style={label}>{p.title} · {reduced ? "reduced motion" : "full motion"}</span>
      <p style={note}>{reduced ? (p.reducedText ?? "No motion: it is drawn at rest.") : p.text}</p>
      <div ref={stage} data-felt="" style={felt}>{p.scene}</div>
      <button type="button" style={button} onClick={replay}>Replay</button>
    </div>
  );
}

const oneCard = <Card data-piece="" face="5" />;

const P = {
  sampleSpring: {
    title: "sampleSpring", scene: oneCard,
    text: "The one damped-spring sampler, released 120 px from rest: overshoots and settles.",
    run: (s) => frames(all(s, "[data-piece]")[0], sampleSpring({ stiffness: 260, damping: 12, from: 1, velocity: 0, dt: 1 / 60, substeps: 1, eps: { x: 0.0005, v: 0.01 }, cap: 240, keepSettled: true }), (v) => `translateX(${120 * v}px)`),
  },
  springKick: {
    title: "springKick", scene: oneCard,
    text: "A velocity kick against a damped spring: starts and ends at rest (the standup furniture's bump).",
    run: (s) => {
      const k = springKick();
      const peak = Math.max(...k.map(Math.abs));
      frames(all(s, "[data-piece]")[0], k, (v) => `translateY(${(-24 * v) / peak}px)`);
    },
  },
  springSettle: {
    title: "springSettle", scene: oneCard,
    text: "Released from a unit displacement: overshoots past rest and settles there.",
    run: (s) => frames(all(s, "[data-piece]")[0], springSettle(), (v) => `translateX(${-160 * v}px)`),
  },
  fallFrames: {
    title: "fallFrames", scene: oneCard,
    text: "Dropped from 160 px under gravity, bouncing until a bounce is too small to see.",
    run: (s) => frames(all(s, "[data-piece]")[0], fallFrames(160), (v) => `translateY(${v}px)`),
  },
  riseFrames: {
    title: "riseFrames",
    scene: [60, 120, 200].map((h) => <div key={h} data-bar="" data-h={String(h)} style={{ width: 40, height: h, background: "var(--tt-signal)", transformOrigin: "50% 100%", borderRadius: 4 }} />),
    text: "Bars rise on a speed-limited spring, so tall bars arrive after short ones.",
    run: (s) => all(s, "[data-bar]").forEach((b) => frames(b, riseFrames(Number(b.dataset.h)), (v) => `scaleY(${v})`)),
  },
  slideIn: {
    title: "slideIn", scene: oneCard,
    text: "Slid in from 240 px under constant friction, stopping exactly at rest.",
    run: (s) => frames(all(s, "[data-piece]")[0], slideIn(240, 1500), (v) => `translateX(${-v}px)`),
  },
  slideOff: {
    title: "slideOff", scene: oneCard,
    text: "The same friction, still moving when the felt's edge clips it.",
    reducedText: "Gone at once; no slide.",
    run: (s) => {
      const { xs } = slideOff(320);
      frames(all(s, "[data-piece]")[0], xs, (v) => `translateX(${v}px)`);
    },
    rest: (s) => { all(s, "[data-piece]")[0].style.visibility = "hidden"; return () => { all(s, "[data-piece]")[0].style.visibility = ""; }; },
  },
  batonFlight: {
    title: "batonFlight",
    scene: <><Seat name="Levi" /><Seat name="Yolanda" data-to="" /><span data-piece="" style={{ position: "absolute", fontSize: 28 }} aria-hidden>🎤</span></>,
    text: "The talking piece thrown seat to seat: a projectile with one turn of spin.",
    run: (s) => {
      const piece = all(s, "[data-piece]")[0];
      const to = all(s, "[data-to]")[0];
      piece.style.left = `${to.offsetLeft + 14}px`;
      piece.style.top = `${to.offsetTop - 36}px`;
      const { frames: f, ms } = batonFlight({ x: -to.offsetLeft + 60, y: 0 }, { x: 0, y: 0 }, 90);
      piece.animate(f, { duration: ms, easing: "linear" });
    },
    rest: (s) => {
      const piece = all(s, "[data-piece]")[0];
      const to = all(s, "[data-to]")[0];
      piece.style.left = `${to.offsetLeft + 14}px`;
      piece.style.top = `${to.offsetTop - 36}px`;
    },
  },
  gravitySink: {
    title: "Gravity cards (gravity.ts)",
    scene: ["1", "5", "13"].map((v, i) => <Card key={v} face={v} data-sink={String(i * 7)} style={{ position: "relative" }} />),
    text: "After a reveal each card sinks by its rank: a damped mass on a spring under its own weight.",
    reducedText: "Each card is drawn at its resting depth.",
    run: (s) => {
      const bodies = all(s, "[data-sink]").map((el) => ({ el, b: makeSink(Number(el.dataset.sink), Number(el.dataset.sink) / 14) }));
      for (const { el } of bodies) el.style.top = "0px";
      return simulate(SINK_DT, () => {
        for (const { el, b } of bodies) { stepSink(b, SINK_DT); el.style.top = `${Math.round(b.y * 2) / 2}px`; }
        return !bodies.every(({ b }) => sinkAtRest(b));
      });
    },
    rest: (s) => { for (const el of all(s, "[data-sink]")) el.style.top = `${el.dataset.sink}px`; },
  },
  tumbleweed: {
    title: "Tumbleweed",
    scene: <span data-weed="" aria-hidden style={{ position: "absolute", bottom: 0, left: 0, width: 40, height: 40, borderRadius: "50%", border: "2px dashed var(--tt-felt-ink-soft)", transform: "translateX(-40px)" }} />,
    text: "Simulated live: gusts of wind roll it over bumpy ground until it leaves the felt.",
    reducedText: "Left out under reduced motion.",
    run: (s) => {
      const el = all(s, "[data-weed]")[0];
      const r = weedRadius(s.clientWidth);
      Object.assign(el.style, { width: `${2 * r}px`, height: `${2 * r}px` });
      const b = makeWeed(r);
      const wind = gusts(7, r);
      const ground = bumpyGround(r);
      let t = 0;
      return simulate(WEED_DT, () => {
        stepWeed(b, WEED_DT, wind(t), ground);
        t += WEED_DT;
        el.style.transform = `translate(${b.x - r}px, ${-b.y}px) rotate(${b.angle}rad)`;
        return b.x - r <= s.clientWidth && t < 12;
      });
    },
  },
  pileOn: {
    title: "Pile-on (planPileOn / playPileOn)",
    scene: <><Seat name="Levi" data-thrower="" /><Seat name="Yolanda" data-target="" /><Seat name="Carrie" data-thrower="" /><Seat name="Dana" data-thrower="" /><div data-layer="" style={layer} /></>,
    text: "The outlier gets a volley: each emoji a solved arc, jittered so it reads as a room.",
    reducedText: "No volley under reduced motion.",
    run: (s) => {
      const l = all(s, "[data-layer]")[0];
      const geometry = measurePileOn({ layer: l, throwers: all(s, "[data-thrower] [data-avatar]"), target: all(s, "[data-target] [data-avatar]")[0], emojiRadius: EMOJI_RADIUS });
      // Elapsed past any reveal wait, so the volley starts at once.
      return geometry ? playPileOn(l, planPileOn(geometry, 1, 1e6), all(s, "[data-target] [data-avatar]")[0]) : undefined;
    },
  },
  kick: {
    title: "Kick (playKick)",
    scene: <><Seat name="Levi" /><Seat name="Yolanda" data-victim="" /><div data-layer="" style={layer} /></>,
    text: "The boot swings on its arc; the seat inherits its speed at contact and flies off.",
    reducedText: "No kick under reduced motion.",
    run: (s) => {
      const l = all(s, "[data-layer]")[0];
      const seat = all(s, "[data-victim]")[0];
      seat.style.visibility = "";
      const plan = planKick(measureKick({ layer: l, seat, avatar: seat.querySelector("[data-avatar]")!, bootPx: BOOT_PX }));
      if (!plan) return;
      const stop = playKick(l, plan, seat, { onContact: () => { seat.style.visibility = "hidden"; }, onExit: () => {} });
      return () => { stop(); seat.style.visibility = ""; };
    },
  },
  dropIn: {
    title: "Seat drop-in (planDropIn + seat-drop)",
    scene: ["Levi", "Yolanda", "Carrie"].map((n) => <Seat key={n} name={n} data-drop={n} />),
    text: "Joining seats fall into their slots with one light bounce, each on its own beat.",
    run: (s) => {
      const seats = all(s, "[data-drop]");
      planDropIn({ joined: seats.map((e) => e.dataset.drop!), seatCount: 3, revealed: false }).forEach((d, i) =>
        css(seats[i], `seat-drop ${Math.round(d.durationMs)}ms linear ${Math.round(d.delayMs)}ms both`, { "--drop-d": `${d.distancePx}px` }));
    },
  },
  fanEntrance: {
    title: "fanMotion entrance (playArrival)", scene: oneCard,
    text: "A story card arrives: it scales up on the deal spring as it fades in.",
    run: (s) => playArrival(all(s, "[data-piece]")[0]),
  },
  fanStamp: {
    title: "fanMotion stamp (playEstimateStamp)",
    scene: <div style={{ display: "flex", alignItems: "center", gap: 8 }}><Card data-piece="" face="8" /><span style={label}>points</span></div>,
    text: "An estimate falls onto its slot, squashes on its bottom edge, and its words wipe in.",
    run: (s) => playEstimateStamp(all(s, "[data-piece]")[0]),
  },
  fanSquaring: {
    title: "fanMotion squaring (playSquaring)",
    scene: [-1.2, 0.8, -0.6].map((t, i) => <Card key={t} face={String(i + 1)} data-slip="" style={{ rotate: `${t}deg` }} />),
    text: "The split is made: the ordinals stamp in. The slips keep their loose resting angle; nothing turns them.",
    run: (s) => playSquaring(all(s, "[data-slip]"), true),
  },
  hop: {
    title: "card-hop keyframes", scene: [0, 1, 2].map((i) => <Card key={i} face="3" data-hop={String(i)} />),
    text: "A ballistic hop with a real second contact, staggered across seats.",
    run: (s) => all(s, "[data-hop]").forEach((c, i) => css(c, `card-hop ${CARD_HOP_MS}ms linear ${i * 40}ms`)),
  },
  wobble: {
    title: "card-wobble keyframes", scene: <><Card face="?" data-wobble="question" /><Card face="☕" data-wobble="coffee" /></>,
    text: "The landing squashes the card and it rocks out to rest, each swing smaller: livelier for ?, heavier for coffee.",
    run: (s) => all(s, "[data-wobble]").forEach((c) => css(c, `card-wobble-${c.dataset.wobble} ${CARD_WOBBLE_MS}ms linear`)),
  },
  highFive: {
    title: "high-five keyframes", scene: <><Seat name="Levi" data-five="right" /><Seat name="Yolanda" data-five="left" /><Seat name="Carrie" data-five="solo" /></>,
    text: "A matched pair leans in and meets at the burst; an odd seat out celebrates alone.",
    run: (s) => all(s, "[data-five]").forEach((c) => css(c, `highfive-${c.dataset.five} 820ms linear both`)),
  },
  cardTurn: {
    title: "card-turn keyframes (the reveal flip)",
    scene: [0, 1, 2].map((i) => (
      <div key={i} style={{ position: "relative", perspective: 600 }}>
        <Card data-turn-back={String(i)} style={{ position: "absolute", inset: 0, backfaceVisibility: "hidden" }} />
        <Card face={String(i + 2)} data-turn-face={String(i)} style={{ backfaceVisibility: "hidden" }} />
      </div>
    )),
    text: "Each card's back turns edge-on and its face turns down onto the felt.",
    run: (s) => {
      all(s, "[data-turn-back]").forEach((c, i) => css(c, `card-turn-out 100ms linear ${i * 70}ms both`));
      all(s, "[data-turn-face]").forEach((c, i) => css(c, `card-turn-in 200ms linear ${100 + i * 70}ms both`));
    },
    rest: (s) => { for (const c of all(s, "[data-turn-back]")) c.style.opacity = "0"; },
  },
  confetti: {
    title: "high-five burst and confetti",
    scene: <div data-confetti="" style={{ position: "relative", width: 1, height: 200 }}>
      {/* Storybook loads tokens.css, not Tailwind: size the burst's pieces as its classes do. */}
      <style>{"[data-confetti] span{position:absolute} [data-confetti] span span{width:6px;height:9px} [data-confetti] span span:first-child{width:34px;height:34px;left:-17px;top:-17px;border-radius:50%}"}</style>
      <BurstOnce />
    </div>,
    text: "The flash at the contact and the confetti thrown from it.",
    run: () => undefined,
  },
  ringMark: {
    title: "standup RingMark",
    scene: <Ring />,
    text: "The marigold piece turns to the current speaker.",
    run: () => undefined,
  },
  dealIn: {
    title: "deal-in keyframes", scene: [-2, 3, -1].map((r) => <Card key={r} data-deal={String(r)} />),
    text: "Dealt from up-left, under-rotated, skidding to its angle under friction.",
    run: (s) => all(s, "[data-deal]").forEach((c, i) => css(c, `deal-in ${CARD_DEAL_MS}ms linear ${i * 60}ms both`, { "--rot": `${c.dataset.deal}deg` })),
    rest: (s) => { for (const c of all(s, "[data-deal]")) c.style.rotate = `${c.dataset.deal}deg`; },
  },
} satisfies Record<string, Primitive>;

const meta = {
  title: "Motion/Primitives",
  parameters: {
    layout: "fullscreen",
    docs: { description: { component: "Every shared motion primitive on felt. Each story plays on load and on Replay; the Reduced stories show the reduced-motion end state. Capture recipe: lib/motion/SWEEP.md." } },
  },
  decorators: [
    (Story) => (
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
const dark = { globals: { theme: "dark" } };
const full = (p: Primitive): Story => ({ render: () => <Demo p={p} reduced={false} /> });
const reduced = (p: Primitive): Story => ({ render: () => <Demo p={p} reduced /> });

export const SampleSpring = full(P.sampleSpring);
export const SampleSpringDark = { ...SampleSpring, ...dark };
export const SampleSpringReduced = reduced(P.sampleSpring);
export const SpringKick = full(P.springKick);
export const SpringKickDark = { ...SpringKick, ...dark };
export const SpringKickReduced = reduced(P.springKick);
export const SpringSettle = full(P.springSettle);
export const SpringSettleDark = { ...SpringSettle, ...dark };
export const SpringSettleReduced = reduced(P.springSettle);
export const FallFrames = full(P.fallFrames);
export const FallFramesDark = { ...FallFrames, ...dark };
export const FallFramesReduced = reduced(P.fallFrames);
export const RiseFrames = full(P.riseFrames);
export const RiseFramesDark = { ...RiseFrames, ...dark };
export const RiseFramesReduced = reduced(P.riseFrames);
export const SlideIn = full(P.slideIn);
export const SlideInDark = { ...SlideIn, ...dark };
export const SlideInReduced = reduced(P.slideIn);
export const SlideOff = full(P.slideOff);
export const SlideOffDark = { ...SlideOff, ...dark };
export const SlideOffReduced = reduced(P.slideOff);
export const BatonFlight = full(P.batonFlight);
export const BatonFlightDark = { ...BatonFlight, ...dark };
export const BatonFlightReduced = reduced(P.batonFlight);
export const GravitySink = full(P.gravitySink);
export const GravitySinkDark = { ...GravitySink, ...dark };
export const GravitySinkReduced = reduced(P.gravitySink);
export const Tumbleweed = full(P.tumbleweed);
export const TumbleweedDark = { ...Tumbleweed, ...dark };
export const TumbleweedReduced = reduced(P.tumbleweed);
export const PileOn = full(P.pileOn);
export const PileOnDark = { ...PileOn, ...dark };
export const PileOnReduced = reduced(P.pileOn);
export const Kick = full(P.kick);
export const KickDark = { ...Kick, ...dark };
export const KickReduced = reduced(P.kick);
export const DropIn = full(P.dropIn);
export const DropInDark = { ...DropIn, ...dark };
export const DropInReduced = reduced(P.dropIn);
export const FanEntrance = full(P.fanEntrance);
export const FanEntranceDark = { ...FanEntrance, ...dark };
export const FanEntranceReduced = reduced(P.fanEntrance);
export const FanStamp = full(P.fanStamp);
export const FanStampDark = { ...FanStamp, ...dark };
export const FanStampReduced = reduced(P.fanStamp);
export const FanSquaring = full(P.fanSquaring);
export const FanSquaringDark = { ...FanSquaring, ...dark };
export const FanSquaringReduced = reduced(P.fanSquaring);
export const Hop = full(P.hop);
export const HopDark = { ...Hop, ...dark };
export const HopReduced = reduced(P.hop);
export const Wobble = full(P.wobble);
export const WobbleDark = { ...Wobble, ...dark };
export const WobbleReduced = reduced(P.wobble);
export const HighFive = full(P.highFive);
export const HighFiveDark = { ...HighFive, ...dark };
export const HighFiveReduced = reduced(P.highFive);
export const CardTurn = full(P.cardTurn);
export const CardTurnReduced = reduced(P.cardTurn);
export const Confetti = full(P.confetti);
export const RingMarkTurn = full(P.ringMark);
export const DealIn = full(P.dealIn);
export const DealInDark = { ...DealIn, ...dark };
export const DealInReduced = reduced(P.dealIn);
