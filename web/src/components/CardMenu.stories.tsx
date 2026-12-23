import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { useRef, useState } from "react";
import { expect, userEvent, within } from "storybook/test";
import { CardMenu } from "./CardMenu";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

function Card() {
  const [isOpen, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="tt-card" style={{ position: "relative", maxWidth: 360, padding: "var(--tt-s4)" }}>
      <button ref={trigger} type="button" className="tt-btn tt-btn-quiet" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
        Blocked by…
      </button>
      {isOpen && (
        <CardMenu
          heading="Docs is blocked by"
          footer="Planning dependency · Completion not checked"
          onClose={(cause) => {
            setOpen(false);
            if (cause !== "outside-press") trigger.current?.focus();
          }}
        >
          {["API", "UI"].map((name) => (
            <label key={name} data-m-choice="">
              <input type="checkbox" className="tt-check" defaultChecked={name === "API"} />
              <span>{name}</span>
            </label>
          ))}
          <button type="button" className="tt-menu-item" disabled>
            Auth (already waits on Docs)
          </button>
        </CardMenu>
      )}
    </div>
  );
}

const meta = { component: Card, decorators: [tabletop] } satisfies Meta<typeof Card>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Open: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    const trigger = page.getByRole("button", { name: "Blocked by…" });
    await userEvent.click(trigger);
    await expect(page.getByRole("group", { name: "Docs is blocked by" })).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect(page.getByRole("checkbox", { name: "API" })).toHaveFocus();
    // The disabled item is skipped: two steps wrap back to the first choice.
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    await expect(page.getByRole("checkbox", { name: "API" })).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect(trigger).toHaveFocus();
    // Left open for the stills and the focus check.
    await userEvent.click(trigger);
  },
};
export const OpenDark: Story = { ...Open, globals: { theme: "dark" } };
