import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useRef, useState } from "react";
import { addDisc, advance, createWorld, paintAt, DISC, type Head } from "./throw";
import { SEATS, SEATS1440, ev, seat, seat1440 } from "./throwFixtures";

// The flick harness (#1521): the sweep's rooms, one throw every 1.6s from `from` to `to` with the
// flick set by the sliders. The engine solves the nominal launch, turns it by `ang`, scales it by
// `spd`, and flies it; nothing re-aims it, so a hard or crooked flick misses.

type Args = { room: "390" | "1440"; from: string; to: string; ang: number; spd: number };

const headsOf = (room: Args["room"]): Record<string, Head> =>
  Object.fromEntries(Object.keys(room === "390" ? SEATS : SEATS1440).map((id) => [id, (room === "390" ? seat : seat1440)(id)]));

function Harness({ room, from, to, ang, spd }: Args) {
  const [, paint] = useState(0);
  const world = useRef(createWorld()), alpha = useRef(0);
  const heads = headsOf(room), h = heads[to] ?? Object.values(heads)[0];
  const w = room === "390" ? 390 : 1440, ht = room === "390" ? 340 : 620;

  useEffect(() => {
    world.current = createWorld();
    const all = headsOf(room), first = Object.values(all)[0], hd = all[to] ?? first, a = all[from] ?? first;
    let n = 0, raf = 0, last = -Infinity;
    const clock = { last: 0, acc: 0 };
    const tick = (now: number) => {
      if (now - last > 1600) { last = now; addDisc(world.current, ev(`f${n++}`, from, to), hd, a, "fly", Math.random, { ang, spd }); }
      alpha.current = advance(world.current, clock, now);
      paint((x) => x + 1);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [room, from, to, ang, spd]);

  return (
    <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: 16, minHeight: "100vh", font: "600 var(--tt-t-small) var(--tt-font-sans)", color: "var(--tt-ink)" }}>
      <p style={{ margin: "0 0 8px" }}>{from} to {to} · ang {ang}° · spd {spd}%</p>
      <div style={{ position: "relative", width: w, height: ht, background: "var(--tt-felt)", overflow: "hidden" }}>
        <div style={{ position: "absolute", left: h.xmin, width: (h.xmax ?? w) - (h.xmin ?? 0), top: h.top, bottom: 0, outline: "1px dashed var(--tt-felt-ink-soft)" }} />
        {Object.entries(heads).map(([id, hd]) => (
          <div key={id} style={{ position: "absolute", left: hd.cx - hd.r, top: hd.cy - hd.r, width: hd.r * 2, height: hd.r * 2, borderRadius: "50%", display: "grid", placeItems: "center",
            background: id === to ? "var(--tt-signal)" : "var(--tt-sunken)", color: id === to ? "var(--tt-signal-on)" : "var(--tt-ink)" }}>{id.slice(0, 2)}</div>
        ))}
        {world.current.discs.filter((d) => !d.dead).map((d) => {
          const p = paintAt(d, alpha.current);
          return <div key={d.id} style={{ position: "absolute", left: p.x - DISC / 2, top: p.y - DISC / 2, width: DISC, height: DISC, borderRadius: "50%", display: "grid", placeItems: "center",
            background: "var(--tt-card-face)", transform: `rotate(${p.ang}deg)`, fontSize: 20 }}>♥</div>;
        })}
      </div>
    </div>
  );
}

const meta = {
  title: "Motion/Flick harness",
  component: Harness,
  parameters: { layout: "fullscreen", focusCheck: "no-controls" },
  args: { room: "390", from: "meghan", to: "carrie", ang: 0, spd: 100 },
  argTypes: {
    room: { control: "inline-radio", options: ["390", "1440"] },
    from: { control: "select", options: [...new Set([...Object.keys(SEATS), ...Object.keys(SEATS1440)])] },
    to: { control: "select", options: [...new Set([...Object.keys(SEATS), ...Object.keys(SEATS1440)])] },
    ang: { control: { type: "range", min: -15, max: 15, step: 1 } },
    spd: { control: { type: "range", min: 75, max: 130, step: 1 } },
  },
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

/** #1409's upward phone throw; at ang 0, spd 100 it keeps its apex under the clip. */
export const UpwardAt390: Story = {};
export const LevelAt390: Story = { args: { from: "derek", to: "carrie" } };
export const UpwardAt1440: Story = { args: { room: "1440", from: "you", to: "L" } };
export const AcrossAt1440: Story = { args: { room: "1440", from: "L", to: "R" } };
