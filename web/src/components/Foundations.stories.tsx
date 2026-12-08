import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CSSProperties, ReactNode } from "react";

// Tabletop foundations, rendered inside the opt-in scope (see DESIGN.md).
// Labels are always ink on surface, so a swatch's own color never carries text.

const COLORS = [
  "ground", "surface", "raised", "sunken", "line", "line-strong", "ink", "ink-soft", "ink-mute",
  "felt", "felt-hi", "felt-deep", "felt-ink", "felt-ink-soft", "action", "action-ink",
  "signal", "signal-ink", "signal-wash", "go", "go-ink", "stop", "stop-wash", "stop-solid",
  "link", "card-back", "card-face", "dim-bg", "dim-ink", "focus", "focus-felt",
];
const TYPE: [string, string, number][] = [
  ["display", "--tt-font-display", 700], ["title", "--tt-font-display", 700],
  ["heading", "--tt-font-display", 700], ["body", "--tt-font-sans", 400],
  ["ui", "--tt-font-sans", 600], ["small", "--tt-font-sans", 400],
  ["micro", "--tt-font-sans", 600], ["code", "--tt-font-mono", 500],
];
const SPACE = ["s1", "s2", "s3", "s4", "s5", "s6", "s8", "s10", "s12"];
const RADII = ["r-control", "r-card", "r-dialog", "r-table"];
const SHADOWS = ["edge-card", "edge-piece", "shadow-float", "shadow-card-play", "focus-ring"];
const MOTION_VALUES: Record<string, string> = {
  "ease-out": "cubic-bezier(0.16, 1, 0.3, 1)",
  "ease-in": "cubic-bezier(0.7, 0, 0.84, 0)",
  "dur-quick": "140ms",
  "dur-move": "320ms",
};
const MOTION = Object.keys(MOTION_VALUES);

const label: CSSProperties = { font: "600 var(--tt-t-micro) var(--tt-font-sans)", color: "var(--tt-ink)" };

function Grid({ children }: { children: ReactNode }) {
  return <div style={{ display: "flex", flexWrap: "wrap", gap: "var(--tt-s4)" }}>{children}</div>;
}

function Tile({ name, children }: { name: string; children: ReactNode }) {
  return (
    <figure style={{ margin: 0, display: "grid", gap: "var(--tt-s2)", justifyItems: "start" }}>
      {children}
      <figcaption style={label}>--tt-{name}</figcaption>
    </figure>
  );
}

function Colors() {
  return (
    <Grid>
      {COLORS.map((c) => (
        <Tile key={c} name={c}>
          <div style={{ width: 96, height: 48, background: `var(--tt-${c})`, borderRadius: "var(--tt-r-control)", boxShadow: "var(--tt-edge-card)" }} />
        </Tile>
      ))}
    </Grid>
  );
}

function Type() {
  return (
    <div style={{ display: "grid", gap: "var(--tt-s4)" }}>
      {TYPE.map(([name, family, weight]) => (
        <p key={name} style={{ margin: 0, font: `${weight} var(--tt-t-${name}) var(${family})`, color: "var(--tt-ink)" }}>
          {name}: Deal the next round
        </p>
      ))}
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

function Shadows() {
  return (
    <Grid>
      {SHADOWS.map((s) => (
        <Tile key={s} name={s}>
          <div style={{ width: 96, height: 64, margin: "var(--tt-s2)", background: "var(--tt-surface)", borderRadius: "var(--tt-r-card)", boxShadow: `var(--tt-${s})` }} />
        </Tile>
      ))}
    </Grid>
  );
}

function Motion() {
  return (
    <dl style={{ margin: 0, display: "grid", gridTemplateColumns: "auto 1fr", gap: "var(--tt-s2) var(--tt-s4)" }}>
      {MOTION.map((m) => (
        <div key={m} style={{ display: "contents" }}>
          <dt style={label}>--tt-{m}</dt>
          <dd style={{ margin: 0, font: "500 var(--tt-t-code) var(--tt-font-mono)", color: "var(--tt-ink-soft)" }}>
            {MOTION_VALUES[m]}
          </dd>
        </div>
      ))}
    </dl>
  );
}


const meta = {
  title: "Foundations",
  decorators: [
    (Story) => (
      <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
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
export const MotionTokens: Story = { render: () => <Motion /> };
export const MotionTokensDark: Story = { ...MotionTokens, ...dark };
