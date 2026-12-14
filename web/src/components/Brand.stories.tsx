import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { Logo } from "./Brand";

const tabletop: Decorator = (Story) => (
  <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", display: "flex", gap: "var(--tt-s4)", alignItems: "center" }}>
    <Story />
  </div>
);

const meta = { component: Logo, decorators: [tabletop], parameters: { focusCheck: "no-controls" } } satisfies Meta<typeof Logo>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const DefaultDark: Story = { globals: { theme: "dark" } };
export const Large: Story = { args: { size: 48 } };
export const LargeDark: Story = { ...Large, globals: { theme: "dark" } };
