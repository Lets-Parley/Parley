import type { Meta, StoryObj } from "@storybook/react-vite";
import { useEffect, useState } from "react";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { splitFanOf, type SplitFan } from "../lib/splitFan";
import { splitEnv } from "./splitStoryFixtures";
import { SplitRail } from "./SplitRail";

const env = splitEnv("plan", "b");
const fan = splitFanOf(env.state, "parent")!;

const meta = {
  component: SplitRail,
  decorators: [(S) => <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}><S /></div>],
  args: { fan, currentStoryId: "b", canEdit: true, onDeal: () => {} },
} satisfies Meta<typeof SplitRail>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Interactive: Story = {
  play: async ({ canvasElement }) => {
    const rail = within(canvasElement);
    await expect(rail.getAllByRole("button", { name: /^Deal / }).length).toBe(3);
    await expect(rail.getAllByRole("listitem").length).toBe(4);
  },
};
export const ReadOnly: Story = {
  args: { canEdit: false },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getAllByRole("button").map((b) => b.textContent)).toEqual(["Story details"]);
  },
};
export const Dark: Story = { globals: { theme: "dark" } };
const width = (w: number) => (S: () => React.JSX.Element) => <div style={{ width: w }}><S /></div>;
export const Phone390: Story = { decorators: [width(390)] };
export const Wide1920: Story = { decorators: [width(1920)] };

const onFelt = (w: number) => (S: () => React.JSX.Element) => (
  <main data-world="tabletop" data-present="" style={{ width: w, padding: 40, background: "var(--tt-felt)", fontSize: w >= 2400 ? 28 : w >= 1900 ? 21 : 16 }}>
    <S />
  </main>
);
// Present is a shared display: no Deal and no Story details, so nothing to focus.
export const PresentAt1440: Story = { args: { canEdit: false, onDeal: undefined, showDetails: false }, parameters: { focusCheck: "no-controls" }, decorators: [onFelt(1440)] };
export const PresentAt2560: Story = { args: { canEdit: false, onDeal: undefined, showDetails: false }, parameters: { focusCheck: "no-controls" }, decorators: [onFelt(2560)] };

// A real 390 viewport, so the rail's phone rules apply: the on-table card reads in full and starts in view.
const phone = { viewport: { options: { phone390: { name: "Phone 390", styles: { width: "390px", height: "844px" }, type: "mobile" } } } };
const fanTitled = (title: string): SplitFan => {
  const e = splitEnv("plan", "b");
  const stories = (e.state as { stories: { id: string; title: string }[] }).stories;
  stories.find((s) => s.id === "b")!.title = title;
  return splitFanOf(e.state, "parent")!;
};
/** Rendered lines of an element's own text, counted from its layout boxes, not its height. */
const lines = (el: Element, visibleOnly = true) => {
  const range = document.createRange();
  range.selectNodeContents(el.firstChild!);
  const bottom = el.getBoundingClientRect().bottom + 1;
  return new Set([...range.getClientRects()].filter((r) => !visibleOnly || r.bottom <= bottom).map((r) => Math.round(r.top))).size;
};
const unclipped = (el: Element) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth;
const railOf = (root: HTMLElement) => root.querySelector<HTMLElement>("[data-split-rail]")!;
const inRail = (root: HTMLElement) => {
  const rail = railOf(root);
  const box = rail.querySelector("[data-on-table]")!.getBoundingClientRect();
  const left = rail.getBoundingClientRect().left + rail.clientLeft;
  return box.left >= left - 0.5 && box.right <= left + rail.clientWidth + 0.5;
};
// Waits out a smooth scroll: the card must be in the box and the rail still between two polls.
const settleInRail = (root: HTMLElement) => {
  let last = NaN;
  return waitFor(() => {
    const now = railOf(root).scrollLeft;
    const moving = now !== last;
    last = now;
    if (moving || !inRail(root)) throw new Error("the on-table story is outside the rail's visible box");
  });
};
// A trusted Escape (light dismiss ignores synthetic keys) under the test runner; the Storybook UI just closes it.
const pressEscape = async () => {
  const runner = "__vitest_browser__" in globalThis ? await import("vitest/browser").catch(() => null) : null;
  if (runner) await runner.userEvent.keyboard("{Escape}");
  else document.querySelector<HTMLElement>(":popover-open")?.hidePopover();
};
// Stands in for the room: a remote deal (currentStoryId) or the phone Queue pane hiding the table.
type Drive = { id?: string; hidden?: boolean; title?: string };
const drive = (detail: Drive) => window.dispatchEvent(new CustomEvent<Drive>("rail-drive", { detail }));
function Driven(props: React.ComponentProps<typeof SplitRail>) {
  const [id, setId] = useState(props.currentStoryId);
  const [hidden, setHidden] = useState(false);
  const [title, setTitle] = useState<string>();
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<Drive>).detail;
      if (d.id) setId(d.id);
      if (d.hidden !== undefined) setHidden(d.hidden);
      if (d.title) setTitle(d.title);
    };
    window.addEventListener("rail-drive", on);
    return () => window.removeEventListener("rail-drive", on);
  }, []);
  return <div hidden={hidden}><SplitRail {...props} fan={title ? fanTitled(title) : props.fan} currentStoryId={id} /></div>;
}
const atPhone = { parameters: phone, globals: { viewport: { value: "phone390" } }, render: (args: React.ComponentProps<typeof SplitRail>) => <Driven {...args} /> };

export const OnTableAt390: Story = {
  ...atPhone,
  play: async ({ canvasElement }) => {
    // An earlier story (Wide1920) can leave the page scrolled sideways.
    window.scrollTo(0, 0);
    const item = railOf(canvasElement).querySelector<HTMLElement>("[data-on-table]")!;
    const title = item.querySelector("h3")!;
    await expect(window.innerWidth).toBe(390);
    await expect(lines(item.querySelector("[data-stand-txt] b")!)).toBe(1);
    await expect(lines(title, false)).toBe(2);
    await expect(unclipped(title)).toBe(true);
    await settleInRail(canvasElement);
    // Story details from #1227 stays on screen at 390 and hands focus back on Escape.
    const trigger = within(item).getByRole("button", { name: "Story details" });
    await userEvent.click(trigger);
    const panel = item.querySelector<HTMLElement>("[data-story-details]")!;
    await waitFor(() => expect(panel.matches(":popover-open")).toBe(true));
    // The panel follows its anchor, so read it once the rail has stopped moving.
    await waitFor(() => {
      const box = panel.getBoundingClientRect();
      if (box.left < 0 || box.right > 390) throw new Error(`Story details spans ${box.left}..${box.right}, outside 0..390`);
    });
    await pressEscape();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    // A new deal brings its card into the rail's box.
    drive({ id: "d" });
    await waitFor(() => expect(railOf(canvasElement).querySelector("[data-on-table]")?.getAttribute("data-fan-item")).toBe("d"));
    await settleInRail(canvasElement);
  },
};
export const LongTitleAt390: Story = {
  ...atPhone,
  args: { fan: fanTitled("abcd ".repeat(40)) },
  play: async ({ canvasElement }) => {
    const title = railOf(canvasElement).querySelector("[data-on-table] h3")!;
    await expect(title.textContent!.indexOf(",")).toBe(200);
    await expect(lines(title)).toBe(3);
    await expect(title.scrollWidth).toBeLessThanOrEqual(title.clientWidth);
  },
};
export const UnbrokenTitleAt390: Story = {
  ...atPhone,
  args: { fan: fanTitled("x".repeat(60)) },
  play: async ({ canvasElement }) => {
    const title = railOf(canvasElement).querySelector("[data-on-table] h3")!;
    await expect(lines(title)).toBeGreaterThan(1);
    await expect(unclipped(title)).toBe(true);
  },
};
// The rail sits below the fold: a remote deal must scroll the rail, never the page.
export const RemoteDealKeepsPage: Story = {
  ...atPhone,
  render: (args) => <><div style={{ height: 1200 }} /><Driven {...args} /></>,
  play: async ({ canvasElement }) => {
    window.scrollTo(0, 0);
    drive({ id: "d" });
    await waitFor(() => expect(railOf(canvasElement).querySelector("[data-on-table]")?.getAttribute("data-fan-item")).toBe("d"));
    await new Promise((r) => setTimeout(r, 300));
    await expect(window.scrollY).toBe(0);
  },
};
// A deal made while the phone Queue pane hides the table shows once Table is back.
export const DealWhileQueueOpen: Story = {
  ...atPhone,
  play: async ({ canvasElement }) => {
    await settleInRail(canvasElement);
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    drive({ hidden: true });
    await frame();
    drive({ id: "d" });
    await waitFor(() => expect(railOf(canvasElement).querySelector("[data-on-table]")?.getAttribute("data-fan-item")).toBe("d"));
    await frame();
    drive({ hidden: false });
    await settleInRail(canvasElement);
  },
};
// Only a deal reveals: once the user swipes the rail, a reflow or the Queue pane round trip leaves it where they put it.
export const SwipeStaysPut: Story = {
  ...atPhone,
  play: async ({ canvasElement }) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await settleInRail(canvasElement);
    const rail = railOf(canvasElement);
    rail.scrollTo({ left: rail.scrollWidth, behavior: "auto" });
    await frame();
    const swiped = rail.scrollLeft;
    await expect(inRail(canvasElement)).toBe(false);
    drive({ title: "Cut production over once the vault policy and the new audit retention rules both land" });
    await new Promise((r) => setTimeout(r, 400));
    await expect(rail.scrollLeft).toBe(swiped);
    drive({ hidden: true });
    await frame();
    drive({ hidden: false });
    await new Promise((r) => setTimeout(r, 400));
    await expect(rail.scrollLeft).toBe(swiped);
  },
};
// The last story on the table, settled at the far right: Story details still ends inside 390.
export const LastOnTableAt390: Story = {
  ...atPhone,
  args: { currentStoryId: "d" },
  play: async ({ canvasElement }) => {
    window.scrollTo(0, 0);
    await settleInRail(canvasElement);
    const item = railOf(canvasElement).querySelector<HTMLElement>("[data-on-table]")!;
    await userEvent.click(within(item).getByRole("button", { name: "Story details" }));
    const panel = item.querySelector<HTMLElement>("[data-story-details]")!;
    await waitFor(() => expect(panel.matches(":popover-open")).toBe(true));
    await waitFor(() => expect(panel.getBoundingClientRect().right).toBeLessThanOrEqual(390));
    await pressEscape();
  },
};
// Present at 390 keeps its 13.75em tracks: the on-table card must not spill into the next one.
export const PresentAt390: Story = {
  args: { canEdit: false, onDeal: undefined, showDetails: false },
  // A wall display nobody scrolls by keyboard; this story pins layout, not Present's scroll access.
  parameters: { ...phone, focusCheck: "no-controls", a11y: { config: { rules: [{ id: "scrollable-region-focusable", enabled: false }] } } },
  globals: { viewport: { value: "phone390" } },
  decorators: [onFelt(390)],
  play: async ({ canvasElement }) => {
    await expect(window.innerWidth).toBe(390);
    const items = [...railOf(canvasElement).querySelectorAll("[data-rail-item]")].map((el) => el.getBoundingClientRect());
    await expect(items.length).toBeGreaterThan(1);
    for (let i = 1; i < items.length; i++) await expect(items[i - 1].right).toBeLessThanOrEqual(items[i].left);
  },
};
