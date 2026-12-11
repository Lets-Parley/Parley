import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { TtIcon, type TtIconName } from "./TtIcon";

const names: TtIconName[] = [
  "spaces", "catalog", "admin", "sliders", "check", "plus", "chev-l", "chev-d",
  "panel", "sun", "moon", "user", "mark", "k-poker", "k-standup", "k-retro",
  "door", "lock", "monitor", "shuffle", "volume", "signout", "arrow-r",
  "download", "upload", "refresh", "sort", "search", "x", "info",
  "unlock", "copy", "eye", "eye-off", "trash", "users", "calendar", "key", "alert", "pencil", "coffee", "plug",
];

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", color: "var(--tt-ink)", minHeight: "100dvh", padding: "var(--tt-s6)" }}>
    <Story />
  </div>
);

const meta = { component: TtIcon, decorators: [tabletop], parameters: { focusCheck: "no-controls", layout: "fullscreen" }, args: { name: "spaces" } } satisfies Meta<typeof TtIcon>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Set: Story = {
  render: () => (
    <ul style={{ display: "grid", gridTemplateColumns: "repeat(6, 96px)", gap: 16, listStyle: "none", margin: 0, padding: 0 }}>
      {names.map((n) => (
        <li key={n} style={{ display: "grid", justifyItems: "center", gap: 6, font: "600 12px var(--tt-font-sans)" }}>
          {n === "mark" ? (
            // The diamond is marigold on its navy tile everywhere the app draws it.
            <span style={{ display: "grid", placeItems: "center", width: 40, height: 40, borderRadius: 10, background: "var(--tt-card-back)" }}>
              <TtIcon name={n} />
            </span>
          ) : (
            <TtIcon name={n} />
          )}
          {n}
        </li>
      ))}
    </ul>
  ),
};
export const SetDark: Story = { ...Set, globals: { theme: "dark" } };
