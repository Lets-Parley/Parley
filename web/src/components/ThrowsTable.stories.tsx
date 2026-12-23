import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { Person } from "../lib/api";
import type { ReceivedReaction } from "../lib/useSession";
import { Felt } from "./Felt";
import { Table } from "./Table";
import { ThrowsProvider } from "./Throws";
import { loadThrowEngine } from "../lib/motion/engine";

const NAMES = ["Carrie", "Kyle", "Yolanda", "Derek", "Meghan", "Rafael"];
const CAST: Person[] = NAMES.map((name, i) => ({ userId: `p${i}`, name, avatarHue: (i * 57) % 360, spectator: false, acceptsThrows: true }));
const EMOTES = ["heart", "laugh", "party", "thumbs-up", "thinking"] as const;

/**
 * The table, six round the ellipse (in rows at 390), with the room's header
 * height above it as in the real room: `from`, at the bottom, throws at every
 * other seat in turn, on a loop, so the throws up to the far side of the
 * table play beside the level ones. The harness for upward arcs.
 */
function Room({ from = "p0", every = 1400 }: { from?: string; every?: number }) {
  const [reactions, setReactions] = useState<ReceivedReaction[]>([]);
  useEffect(() => {
    let n = 0;
    const id = setInterval(() => {
      const to = CAST.filter((p) => p.userId !== from)[n % (CAST.length - 1)].userId;
      const r = { id: `u${n}`, from, to, emote: EMOTES[n % EMOTES.length], at: Date.now() };
      n++;
      setReactions((list) => [...list.slice(-20), r]);
    }, every);
    return () => clearInterval(id);
  }, [from, every]);
  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "200px 16px 16px", minHeight: "100vh" }}>
      <ThrowsProvider sessionId="story" meId={from} people={CAST} reactions={reactions} live>
        <Felt>
          <Table seated={CAST} spectators={[]} online={new Set(CAST.map((p) => p.userId))} votedUserIds={[]} votes={new Map()}
            revealed={false} consensus={false} facilitatorId="p0" meId={from} />
        </Felt>
      </ThrowsProvider>
    </div>
  );
}

const meta = {
  // The engine is its own chunk: a story starts with it loaded, as a settled room has it.
  loaders: [loadThrowEngine],
  component: Room,
  parameters: {
    layout: "fullscreen",
    focusCheck: "no-controls",
    a11y: { config: { rules: [{ id: "label-content-name-mismatch", enabled: false }] } },
    viewport: {
      options: {
        w390: { name: "390", styles: { width: "390px", height: "844px" }, type: "mobile" },
        w1024: { name: "1024", styles: { width: "1024px", height: "880px" }, type: "desktop" },
        w1440: { name: "1440", styles: { width: "1440px", height: "900px" }, type: "desktop" },
      },
    },
  },
} satisfies Meta<typeof Room>;
export default meta;
type Story = StoryObj<typeof meta>;

export const UpwardAt1440: Story = { globals: { viewport: { value: "w1440", isRotated: false } } };
export const UpwardAt1024: Story = { globals: { viewport: { value: "w1024", isRotated: false } } };
export const UpwardAt390: Story = { args: { from: "p4" }, globals: { viewport: { value: "w390", isRotated: false } } };
