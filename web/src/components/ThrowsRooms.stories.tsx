import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { StandupCircle } from "./StandupCircle";
import { ThrowsProvider } from "./Throws";
import { loadThrowEngine } from "../lib/motion/engine";

const CAST: Person[] = [
  { userId: "carrie", name: "Carrie", avatarHue: 200, spectator: false, acceptsThrows: true },
  { userId: "kyle", name: "Kyle", avatarHue: 20, spectator: false, acceptsThrows: true },
  { userId: "yolanda", name: "Yolanda", avatarHue: 280, spectator: false, acceptsThrows: true },
  { userId: "derek", name: "Derek", avatarHue: 140, spectator: false, acceptsThrows: true },
  { userId: "meghan", name: "Meghan", avatarHue: 340, spectator: false, acceptsThrows: true },
];
type Script = [number, Omit<ReceivedReaction, "at">][];

/**
 * Throws in the standup circle, the room with the least headroom at 390px:
 * a column arcs in under the clip, the fourth makes the oldest tip off, and
 * the rest ride down. The motion harness for frame strips; `reduce` swaps in
 * the reduced-motion path.
 */
function Standup({ script, reduce = false }: { script: Script; reduce?: boolean }) {
  const [reactions, setReactions] = useState<ReceivedReaction[]>([]);
  useEffect(() => {
    document.documentElement.classList.toggle("reduce", reduce);
    const timers = script.map(([ms, r]) => setTimeout(() => setReactions((list) => [...list, { ...r, at: Date.now() }]), ms));
    return () => { timers.forEach(clearTimeout); document.documentElement.classList.remove("reduce"); };
  }, [script, reduce]);
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: 16, minHeight: "100vh" }}>
      <ThrowsProvider sessionId="story" meId="carrie" people={CAST} reactions={reactions} live>
        <StandupCircle holder="kyle" seats={CAST.map((p) => (p.userId === "kyle" ? { id: p.userId, name: p.name, hue: p.avatarHue, state: "speaking", label: "Speaking" } : { id: p.userId, name: p.name, hue: p.avatarHue, state: "ready", label: "Ready", me: p.userId === "carrie" }))} />
      </ThrowsProvider>
    </div>
  );
}

const meta = {
  // The engine is its own chunk: a story starts with it loaded, as a settled room has it.
  loaders: [loadThrowEngine],
  component: Standup,
  // The seat is named for the person ("Kyle, Ready"); axe reads the face's aria-hidden initials as a visible label.
  parameters: { layout: "fullscreen", a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } } },
} satisfies Meta<typeof Standup>;
export default meta;
type Story = StoryObj<typeof meta>;

const at = (ms: number, id: string, from: string, emote: ReceivedReaction["emote"]): Script[number] => [ms, { id, from, to: "kyle", emote }];
const FOUR: Script = [at(300, "p1", "yolanda", "heart"), at(700, "p2", "derek", "party"), at(1100, "p3", "meghan", "laugh"), at(1500, "p4", "carrie", "thumbs-up")];

export const Column: Story = { args: { script: FOUR } };
export const ColumnDark: Story = { ...Column, globals: { theme: "dark" } };
export const ColumnReduced: Story = { args: { script: FOUR, reduce: true } };
/** A self emote and three throws a frame apart: the column holds two, the rest glance off it and fall away. */
export const Burst: Story = { args: { script: [[300, { id: "b0", from: "kyle", to: "kyle", emote: "party" }], at(316, "b1", "yolanda", "heart"), at(332, "b2", "derek", "laugh"), at(348, "b3", "meghan", "thinking")] } };
export const BurstDark: Story = { ...Burst, globals: { theme: "dark" } };
