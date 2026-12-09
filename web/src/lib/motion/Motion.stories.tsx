import type { Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState, type CSSProperties, type ReactNode, type Ref } from "react";
import { flip, flipLayout } from "./flip";
import { squash, throwTo } from "./impact";

// The Tabletop motion helpers on real felt. Each story pins `reduced` so the
// normal and reduced paths sit side by side whatever the OS setting is.

const label: CSSProperties = { font: "600 var(--tt-t-small) var(--tt-font-sans)", color: "var(--tt-ink)" };
const note: CSSProperties = { font: "400 var(--tt-t-small) var(--tt-font-sans)", color: "var(--tt-ink-soft)", margin: 0 };
const felt: CSSProperties = {
  position: "relative", height: 320, background: "var(--tt-felt-bg)", boxShadow: "var(--tt-felt-rail)",
  borderRadius: "var(--tt-r-table)", padding: "var(--tt-s10)", display: "flex", alignItems: "flex-end", overflow: "hidden",
};
const button: CSSProperties = {
  justifySelf: "start", height: 36, padding: "0 14px", border: 0, borderRadius: "var(--tt-r-control)",
  background: "var(--tt-sunken)", color: "var(--tt-ink)", font: "600 var(--tt-t-ui) var(--tt-font-sans)",
};

function Card({ cardRef, face = false }: { cardRef?: Ref<HTMLDivElement>; face?: boolean }) {
  return (
    <div ref={cardRef} role="img" aria-label={face ? "Card showing 5" : "Face-down card"} style={{
      width: 46, aspectRatio: "46 / 64", flex: "none", borderRadius: 46 * 0.17, display: "grid", placeItems: "center",
      background: face ? "var(--tt-card-face)" : "var(--tt-card-back)", color: "var(--tt-card-ink)",
      boxShadow: face ? "var(--tt-shadow-card-play)" : "inset 0 0 0 2px var(--tt-signal), var(--tt-shadow-card-play)",
      font: "700 var(--tt-t-heading) var(--tt-font-display)",
    }}>
      {face ? "5" : <span style={{ width: "36%", aspectRatio: "1", background: "var(--tt-signal)", clipPath: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)" }} />}
    </div>
  );
}

function Seat({ seatRef, initials = "PS", name = "Yolanda" }: { seatRef: Ref<HTMLDivElement>; initials?: string; name?: string }) {
  return (
    <div ref={seatRef} role="img" aria-label={`${name}'s seat`} style={{
      width: 88, height: 88, flex: "none", borderRadius: "var(--tt-r-round)", background: "var(--tt-signal)",
      boxShadow: "var(--tt-seat-ring)", color: "var(--tt-signal-on)", display: "grid", placeItems: "center",
      font: "700 var(--tt-t-ui) var(--tt-font-sans)",
    }}>{initials}</div>
  );
}

function Demo({ title, reduced, text, onReplay, children }: { title: string; reduced: boolean; text: string; onReplay: () => void; children: ReactNode }) {
  return (
    <div style={{ display: "grid", gap: "var(--tt-s3)", maxWidth: 560 }}>
      <span style={label}>{title} · {reduced ? "reduced motion" : "full motion"}</span>
      <p style={note}>{text}</p>
      <div style={felt}>{children}</div>
      <button type="button" style={button} onClick={onReplay}>Replay</button>
    </div>
  );
}

/** Drop any fill-forwards animation so the element is back at its start. */
function reset(...els: (Element | null)[]) {
  for (const el of els) el?.getAnimations().forEach((a) => a.cancel());
}

function Throw({ reduced }: { reduced: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const seat = useRef<HTMLDivElement>(null);
  const replay = () => {
    reset(card.current, seat.current);
    if (card.current) Object.assign(card.current.style, { translate: "", rotate: "" });
    if (card.current && seat.current) void throwTo(card.current, seat.current, { reduced });
  };
  return (
    <Demo title="throwTo" reduced={reduced} onReplay={replay}
      text={reduced ? "Lands on the seat at once; no arc, no squash." : "A projectile under constant gravity with one spin; the seat squashes on landing."}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", width: "100%" }}>
        <Card cardRef={card} />
        <Seat seatRef={seat} />
      </div>
    </Demo>
  );
}

function ThrowRetargetDemo() {
  const card = useRef<HTMLDivElement>(null);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  const throwAt = (seat: HTMLDivElement | null) => {
    if (card.current && seat) void throwTo(card.current, seat, { reduced: false });
  };
  const home = () => {
    reset(card.current, left.current, right.current);
    if (card.current) Object.assign(card.current.style, { translate: "", rotate: "" });
  };
  return (
    <div style={{ display: "grid", gap: "var(--tt-s3)", maxWidth: 560 }}>
      <span style={label}>throwTo retarget · full motion</span>
      <p style={note}>Throw at one seat, then click the other while the card is in the air: it turns from where it is, at its current angle.</p>
      <div style={felt}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-end", width: "100%" }}>
          <Seat seatRef={left} initials="SK" name="Levi" />
          <Card cardRef={card} />
          <Seat seatRef={right} />
        </div>
      </div>
      <div style={{ display: "flex", gap: "var(--tt-s2)" }}>
        <button type="button" style={button} onClick={() => throwAt(left.current)}>Throw to Levi</button>
        <button type="button" style={button} onClick={() => throwAt(right.current)}>Throw to Yolanda</button>
        <button type="button" style={button} onClick={home}>Reset</button>
      </div>
    </div>
  );
}

function Squash({ reduced }: { reduced: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const replay = () => {
    reset(card.current);
    if (card.current) void squash(card.current, { reduced });
  };
  return (
    <Demo title="squash" reduced={reduced} onReplay={replay}
      text={reduced ? "Stays at rest; the promise still resolves." : "Compresses on impact, then a damped spring rebounds it to rest."}>
      <div style={{ margin: "0 auto" }}><Card cardRef={card} face /></div>
    </Demo>
  );
}

function Flip({ reduced }: { reduced: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const replay = () => {
    const el = card.current;
    const row = el?.parentElement;
    if (!el || !row) return;
    reset(el);
    // The layout change must be synchronous for FLIP to measure it.
    void flipLayout(el, () => {
      row.style.justifyContent = row.style.justifyContent === "flex-end" ? "flex-start" : "flex-end";
    }, { reduced });
  };
  return (
    <Demo title="flipLayout (FLIP)" reduced={reduced} onReplay={replay}
      text={reduced ? "Jumps to the other side of the felt." : "Re-lays out, then springs from the old slot to the new one."}>
      <div style={{ display: "flex", justifyContent: "flex-start", width: "100%" }}>
        <Card cardRef={card} face />
      </div>
    </Demo>
  );
}

function CardFlipDemo({ reduced }: { reduced: boolean }) {
  const card = useRef<HTMLDivElement>(null);
  const [face, setFace] = useState(false);
  const replay = () => {
    reset(card.current);
    setFace(false);
    // Let the face-down card paint before it turns.
    requestAnimationFrame(() => {
      if (card.current) void flip(card.current, { swap: () => setFace(true), reduced });
    });
  };
  return (
    <Demo title="flip (card)" reduced={reduced} onReplay={replay}
      text={reduced ? "The face appears in place; no turn." : "Turns edge-on in perspective, swaps to the face, turns back, and settles with a small squash."}>
      <div style={{ margin: "0 auto" }}><Card cardRef={card} face={face} /></div>
    </Demo>
  );
}

const meta = {
  title: "Motion/Tabletop helpers",
  parameters: {
    layout: "fullscreen",
    docs: { description: { component: "Every story pins `reduced` explicitly: the full-motion stories pass `reduced: false` and play even when the OS asks for reduced motion; the Reduced stories pass `reduced: true`. In product, pass `useMotionPreference().reduced`." } },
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

export const ThrowTo: Story = { render: () => <Throw reduced={false} /> };
export const ThrowToDark: Story = { ...ThrowTo, ...dark };
export const ThrowToReduced: Story = { render: () => <Throw reduced /> };
export const ThrowToReducedDark: Story = { ...ThrowToReduced, ...dark };
export const ThrowRetarget: Story = { render: () => <ThrowRetargetDemo /> };
export const ThrowRetargetDark: Story = { ...ThrowRetarget, ...dark };
export const SquashOnImpact: Story = { render: () => <Squash reduced={false} /> };
export const SquashOnImpactDark: Story = { ...SquashOnImpact, ...dark };
export const SquashReduced: Story = { render: () => <Squash reduced /> };
export const SquashReducedDark: Story = { ...SquashReduced, ...dark };
export const FlipLayout: Story = { render: () => <Flip reduced={false} /> };
export const FlipLayoutDark: Story = { ...FlipLayout, ...dark };
export const FlipReduced: Story = { render: () => <Flip reduced /> };
export const FlipReducedDark: Story = { ...FlipReduced, ...dark };
export const CardFlip: Story = { render: () => <CardFlipDemo reduced={false} /> };
export const CardFlipDark: Story = { ...CardFlip, ...dark };
export const CardFlipReduced: Story = { render: () => <CardFlipDemo reduced /> };
export const CardFlipReducedDark: Story = { ...CardFlipReduced, ...dark };
