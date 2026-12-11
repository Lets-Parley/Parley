import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Felt } from "./Felt";
import { PlayingCard } from "./PlayingCard";
import { Seat } from "./Seat";

const onFelt: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)" }}>
    {/* Headroom: the emote's arc peaks up to 125px above its launch. */}
    <Felt style={{ padding: "180px 40px 40px", display: "flex", gap: 32, justifyContent: "center" }}>
      <Story />
    </Felt>
  </div>
);

const meta = {
  parameters: { focusCheck: "no-controls" },
  component: Seat,
  decorators: [onFelt],
  args: { name: "Yolanda Raman", hue: 200, state: "Voted", children: <PlayingCard state="back" /> },
} satisfies Meta<typeof Seat>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Voted: Story = {};
export const Dark: Story = { globals: { theme: "dark" } };
export const Me: Story = {
  args: { me: true, state: "you · choosing", icon: "ada", children: <PlayingCard state="slot" /> },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-seat-dot]")).toBeVisible();
    await expect(within(canvasElement).getByText("you · choosing")).toBeVisible();
  },
};
export const Offline: Story = {
  args: { offline: true, state: undefined, children: undefined },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("Offline")).toBeVisible();
  },
};
export const OfflineDark: Story = { ...Offline, globals: { theme: "dark" } };
/** Away from the table with a card still down: the avatar dims, the state says why. */
export const AwayGuest: Story = {
  args: { offline: true, state: "guest · away", children: <PlayingCard state="back" /> },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("guest · away")).toBeVisible();
  },
};
/** Whoever runs the room wears the puck. */
export const Facilitator: Story = {
  args: { facilitator: true },
  play: async ({ canvasElement }) => {
    await expect(canvasElement.querySelector("[data-facilitator-dot]")).toBeVisible();
  },
};

function Emoting() {
  const [emote, setEmote] = useState<{ emote: "party"; id: number } | null>(null);
  return (
    <>
      <Seat name="Yolanda Raman" hue={200} state="Voted" emote={emote} />
      <button type="button" className="tt-btn tt-btn-piece" onClick={() => setEmote((e) => ({ emote: "party", id: (e?.id ?? 0) + 1 }))}>
        Send party
      </button>
    </>
  );
}

export const EmoteInteraction: Story = {
  render: () => <Emoting />,
  play: async ({ canvasElement }) => {
    await new Promise((r) => setTimeout(r, 600));
    const page = within(canvasElement);
    await expect(page.queryByRole("img", { name: "Yolanda Raman: party" })).toBeNull();
    await userEvent.click(page.getByRole("button", { name: "Send party" }));
    await expect(page.getByRole("img", { name: "Yolanda Raman: party" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    (canvasElement.ownerDocument.activeElement as HTMLElement | null)?.blur();
  },
};

// The first emote from nothing: it arrives once after mount and plays out.
function FirstEmote() {
  const [emote, setEmote] = useState<{ emote: "thumbs-up"; id: number } | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setEmote({ emote: "thumbs-up", id: 1 }), 300);
    return () => clearTimeout(t);
  }, []);
  return <Seat name="Yolanda Raman" hue={200} state="Voted" emote={emote} />;
}

export const EmoteArrival: Story = {
  render: () => <FirstEmote />,
  play: async ({ canvasElement }) => {
    const badge = await within(canvasElement).findByRole("img", { name: "Yolanda Raman: thumbs up" });
    // The badge fades in from nothing; it is seen once the entrance is under way.
    await waitFor(() => expect(badge).toBeVisible());
  },
};

function Reduced({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    document.documentElement.classList.add("reduce");
    return () => document.documentElement.classList.remove("reduce");
  }, []);
  return <>{children}</>;
}

export const EmoteArrivalReduced: Story = {
  render: () => (
    <Reduced>
      <FirstEmote />
    </Reduced>
  ),
  play: EmoteArrival.play,
};

/** Your seat while live: React opens the reaction bar; a pick flies the badge off the avatar. */
export const MeReacting: Story = {
  render: function Render(args) {
    const [emote, setEmote] = useState<{ emote: "party"; id: number } | null>(null);
    return <Seat {...args} emote={emote} onReact={(e) => setEmote((p) => ({ emote: e as "party", id: (p?.id ?? 0) + 1 }))} />;
  },
  args: { me: true, name: "Carrie Mitchell", state: "you · choosing", children: <PlayingCard state="slot" /> },
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "React" }));
    await waitFor(() => expect(c.getByRole("group", { name: "Reactions" })).toBeVisible());
  },
};
