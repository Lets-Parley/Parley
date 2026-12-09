import type { Meta, StoryObj } from "@storybook/react-vite";
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useMotionPreference } from "../lib/motionPreference";

// Tabletop foundations, rendered inside the opt-in scope (see DESIGN.md).
// Every printed value is read from the computed style, never typed here.
// tokens.test.ts fails if a declared color or radius token is missing below.

const COLORS = [
  "ground", "surface", "raised", "sunken", "line", "line-strong", "ink", "ink-soft", "ink-mute",
  "felt", "felt-hi", "felt-deep", "felt-ink", "felt-ink-soft", "action", "action-ink",
  "signal", "signal-text", "signal-on", "signal-hi", "signal-wash", "go", "go-ink",
  "stop", "stop-wash", "stop-solid", "stop-solid-ink", "link",
  "card-back", "card-face", "card-ink", "dim-bg", "dim-ink", "focus", "focus-halo", "focus-felt",
];
/** Text tokens, each shown on the ground it is drawn on. */
const TEXT_ON: Record<string, string> = {
  ink: "ground", "ink-soft": "surface", "ink-mute": "sunken", "felt-ink": "felt", "felt-ink-soft": "felt-deep",
  "action-ink": "action", "signal-text": "surface", "signal-on": "signal", "go-ink": "go", stop: "surface",
  "stop-solid-ink": "stop-solid", link: "surface", "card-ink": "card-face", "dim-ink": "dim-bg",
};
const TYPE: [string, string, number, string?][] = [
  ["display", "--tt-font-display", 700, "--tt-track-display"],
  ["title", "--tt-font-display", 700, "--tt-track-title"],
  ["heading", "--tt-font-display", 700, "--tt-track-heading"],
  ["body", "--tt-font-sans", 400], ["ui", "--tt-font-sans", 600], ["small", "--tt-font-sans", 400],
  ["micro", "--tt-font-sans", 600], ["code", "--tt-font-mono", 500],
];
const SPACE = ["s1", "s2", "s3", "s4", "s5", "s6", "s8", "s10", "s12"];
const RADII = ["r-control", "r-card", "r-dialog", "r-table", "r-round", "r-menu-row", "r-tooltip", "r-toast"];
const MOTION = ["ease-out", "ease-in", "dur-quick", "dur-move"];

const label: CSSProperties = { font: "600 var(--tt-t-micro) var(--tt-font-sans)", color: "var(--tt-ink)" };
const mono: CSSProperties = { font: "500 var(--tt-t-micro) var(--tt-font-mono)", color: "var(--tt-ink-soft)" };

/** A token's computed value, read from inside the scope. */
function Value({ name }: { name: string }) {
  const ref = useRef<HTMLElement>(null);
  const [v, setV] = useState("");
  useLayoutEffect(() => {
    if (ref.current) setV(getComputedStyle(ref.current).getPropertyValue(`--tt-${name}`).trim());
  }, [name]);
  return <code ref={ref} style={mono}>{v}</code>;
}

function Grid({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--tt-s4)" }}>{children}</div>;
}

function Tile({ name, children }: { name: string; children: ReactNode }) {
  return (
    <figure style={{ margin: 0, display: "grid", gap: "var(--tt-s1)", justifyItems: "start", width: 128 }}>
      {children}
      <figcaption style={label}>--tt-{name}</figcaption>
      <Value name={name} />
    </figure>
  );
}

function Colors() {
  return (
    <Grid>
      {COLORS.map((c) => (
        <Tile key={c} name={c}>
          <div
            style={{
              width: 128, height: 56, display: "grid", placeItems: "center",
              background: TEXT_ON[c] ? `var(--tt-${TEXT_ON[c]})` : `var(--tt-${c})`,
              color: `var(--tt-${c})`, font: "600 var(--tt-t-ui) var(--tt-font-sans)",
              borderRadius: "var(--tt-r-control)", boxShadow: "var(--tt-edge-card)",
            }}
          >
            {TEXT_ON[c] ? `Aa on ${TEXT_ON[c]}` : null}
          </div>
        </Tile>
      ))}
    </Grid>
  );
}

function TypeRow({ name, family, weight, track }: { name: string; family: string; weight: number; track?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const [spec, setSpec] = useState("");
  useLayoutEffect(() => {
    if (!ref.current) return;
    const s = getComputedStyle(ref.current);
    const px = parseFloat(s.fontSize);
    setSpec(`${px / 16}rem / ${px}px · line ${s.lineHeight} · ${s.fontWeight} · tracking ${s.letterSpacing} · ${s.fontFamily.split(",")[0]}`);
  }, []);
  return (
    <div style={{ display: "grid", gap: "var(--tt-s1)" }}>
      <p ref={ref} style={{ margin: 0, font: `${weight} var(--tt-t-${name}) var(${family})`, letterSpacing: track ? `var(${track})` : undefined, color: "var(--tt-ink)" }}>
        Deal the next round
      </p>
      <span style={mono}>
        {name}{name === "micro" ? " (12px floor)" : ""}: {spec}
      </span>
    </div>
  );
}

function Type() {
  return (
    <div style={{ display: "grid", gap: "var(--tt-s5)" }}>
      {TYPE.map(([name, family, weight, track]) => <TypeRow key={name} name={name} family={family} weight={weight} track={track} />)}
    </div>
  );
}

function Spacing() {
  return (
    <div style={{ display: "grid", gap: "var(--tt-s2)" }}>
      {SPACE.map((s) => (
        <Tile key={s} name={s}>
          <div style={{ width: `var(--tt-${s})`, height: 16, background: "var(--tt-ink-soft)" }} />
        </Tile>
      ))}
    </div>
  );
}

function Radius() {
  return (
    <Grid>
      {RADII.map((r) => (
        <Tile key={r} name={r}>
          <div style={{ width: 96, height: 64, background: "var(--tt-surface)", borderRadius: `var(--tt-${r})`, boxShadow: "var(--tt-edge-card)" }} />
        </Tile>
      ))}
    </Grid>
  );
}

/** Chrome elevation: hairline at rest, float for layers, piece edge for solid buttons. */
function Shadows() {
  return (
    <Grid>
      <Tile name="edge-card">
        <div style={{ width: 128, height: 64, background: "var(--tt-surface)", borderRadius: "var(--tt-r-card)", boxShadow: "var(--tt-edge-card)" }} />
      </Tile>
      <Tile name="shadow-float">
        <div style={{ width: 128, height: 64, background: "var(--tt-raised)", borderRadius: "var(--tt-r-card)", boxShadow: "var(--tt-shadow-float), var(--tt-edge-card)" }} />
      </Tile>
      <Tile name="edge-piece">
        <button type="button" style={{ height: 36, padding: "0 14px", border: 0, borderRadius: "var(--tt-r-control)", background: "var(--tt-action)", color: "var(--tt-action-ink)", font: "600 var(--tt-t-ui) var(--tt-font-sans)", boxShadow: "var(--tt-edge-piece)" }}>
          Reveal
        </button>
      </Tile>
      <Tile name="focus-ring">
        <div style={{ width: 128, height: 36, background: "var(--tt-surface)", borderRadius: "var(--tt-r-control)", boxShadow: "var(--tt-focus-ring)" }} />
      </Tile>
    </Grid>
  );
}

/** The table: the only place card-play, the seat ring and the felt focus ring belong. */
function Felt() {
  return (
    <div style={{ display: "grid", gap: "var(--tt-s3)", maxWidth: 560 }}>
      <div style={{ background: "var(--tt-felt-bg)", boxShadow: "var(--tt-felt-rail)", borderRadius: "var(--tt-r-table)", color: "var(--tt-felt-ink)", padding: "var(--tt-s10)", display: "flex", flexWrap: "wrap", gap: "var(--tt-s8)", alignItems: "center" }}>
        <div role="img" aria-label="Face-down card" style={{ width: 46, aspectRatio: "46 / 64", borderRadius: 46 * 0.17, background: "var(--tt-card-back)", boxShadow: "inset 0 0 0 2px var(--tt-signal), var(--tt-shadow-card-play)", display: "grid", placeItems: "center" }}>
          <span style={{ width: "36%", aspectRatio: "1", background: "var(--tt-signal)", clipPath: "polygon(50% 0, 100% 50%, 50% 100%, 0 50%)" }} />
        </div>
        <div style={{ display: "grid", gap: "var(--tt-s1)" }}>
          <span style={{ font: "600 var(--tt-t-small) var(--tt-font-sans)", whiteSpace: "nowrap" }}>Yolanda voted</span>
          <span style={{ font: "500 var(--tt-t-micro) var(--tt-font-sans)", color: "var(--tt-felt-ink-soft)", whiteSpace: "nowrap" }}>Waiting on two</span>
        </div>
        <button type="button" style={{ marginLeft: "auto", height: 36, padding: "0 14px", border: 0, borderRadius: "var(--tt-r-control)", background: "transparent", color: "var(--tt-felt-ink)", font: "600 var(--tt-t-ui) var(--tt-font-sans)", boxShadow: "var(--tt-focus-ring-felt)", whiteSpace: "nowrap" }}>
          Focused on felt
        </button>
      </div>
      <div style={{ display: "flex", gap: "var(--tt-s6)", flexWrap: "wrap" }}>
        {["felt-bg", "felt-rail", "shadow-card-play", "focus-ring-felt"].map((n) => (
          <span key={n} style={label}>--tt-{n}</span>
        ))}
      </div>
    </div>
  );
}

/** The two easings at the two durations. Static under reduced motion. */
function Motion() {
  const { reduced } = useMotionPreference();
  const [on, setOn] = useState(false);
  const rows: [string, string][] = [["ease-out", "dur-quick"], ["ease-out", "dur-move"], ["ease-in", "dur-quick"], ["ease-in", "dur-move"]];
  return (
    <div style={{ display: "grid", gap: "var(--tt-s5)", maxWidth: 560 }}>
      <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: "var(--tt-s2) var(--tt-s4)" }}>
        {MOTION.map((m) => (
          <div key={m} style={{ display: "contents" }}>
            <dt style={label}>--tt-{m}</dt>
            <dd style={{ margin: 0 }}><Value name={m} /></dd>
          </div>
        ))}
      </dl>
      <button type="button" onClick={() => setOn((v) => !v)} disabled={reduced} style={{ justifySelf: "start", height: 36, padding: "0 14px", border: 0, borderRadius: "var(--tt-r-control)", background: "var(--tt-sunken)", color: "var(--tt-ink)", font: "600 var(--tt-t-ui) var(--tt-font-sans)" }}>
        {reduced ? "Reduced motion is on" : "Play"}
      </button>
      {rows.map(([ease, dur]) => (
        <div key={ease + dur} style={{ display: "grid", gap: "var(--tt-s1)" }}>
          <span style={label}>{ease} · {dur}</span>
          <div style={{ height: 16, background: "var(--tt-sunken)", borderRadius: "var(--tt-r-round)" }}>
            <div style={{ width: 16, height: 16, borderRadius: "var(--tt-r-round)", background: "var(--tt-ink)", transform: on && !reduced ? "translateX(240px)" : "none", transition: reduced ? "none" : `transform var(--tt-${dur}) var(--tt-${ease})` }} />
          </div>
        </div>
      ))}
    </div>
  );
}

const meta = {
  title: "Foundations",
  parameters: { layout: "fullscreen" },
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

export const ColorTokens: Story = { render: () => <Colors /> };
export const ColorTokensDark: Story = { ...ColorTokens, ...dark };
export const TypeScale: Story = { render: () => <Type /> };
export const TypeScaleDark: Story = { ...TypeScale, ...dark };
export const SpacingScale: Story = { render: () => <Spacing /> };
export const SpacingScaleDark: Story = { ...SpacingScale, ...dark };
export const RadiusScale: Story = { render: () => <Radius /> };
export const RadiusScaleDark: Story = { ...RadiusScale, ...dark };
export const ShadowTokens: Story = { render: () => <Shadows /> };
export const ShadowTokensDark: Story = { ...ShadowTokens, ...dark };
export const FeltTable: Story = { render: () => <Felt /> };
export const FeltTableDark: Story = { ...FeltTable, ...dark };
export const MotionTokens: Story = { render: () => <Motion /> };
export const MotionTokensDark: Story = { ...MotionTokens, ...dark };
