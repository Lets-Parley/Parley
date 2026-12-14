import type { Decorator, Meta, StoryObj } from "@storybook/react-vite";
import { QueryClient, QueryClientProvider, type InfiniteData } from "@tanstack/react-query";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { Kudos } from "./Kudos";
import type { Kudo, Person } from "../lib/api";
import { ToastProvider } from "../lib/ui";

const members: Person[] = [
  { userId: "carrie", name: "Carrie Lawson", avatarHue: 200, avatarIcon: "bo", spectator: false },
  { userId: "kyle", name: "Kyle Brennan", avatarHue: 30, avatarIcon: "cleo", spectator: false },
  { userId: "sam", name: "Sam Okafor", avatarHue: 120, avatarIcon: "noor", spectator: false },
];

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const kudo = (id: string, from: string, to: string, text: string, minutes: number, over: Partial<Kudo> = {}): Kudo => ({
  id, fromUserId: from, toUserId: to, text, createdAt: ago(minutes), sessionId: "", ...over,
});
const wall: Kudo[] = [
  kudo("k1", "kyle", "sam", "Thanks for taking the on-call swap at the last minute.", 12),
  kudo("k2", "carrie", "kyle", "The vault runbook saved us an afternoon.", 190),
  kudo("k3", "sam", "carrie", "Your split of the credentials story made it estimable. Thank you for the extra care you took with the notes.", 1500, { answer: "Glad it helped." }),
];

/** Seeds the wall and the waiting letters, so a story makes no request. */
const providers: Decorator = (Story, { parameters }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData<InfiniteData<Kudo[], Kudo | null>>(["kudos", "acme", "platform"], { pageParams: [null], pages: [parameters.wall ?? wall] });
  qc.setQueryData<Kudo[]>(["kudos", "acme", "platform", "waiting"], parameters.waiting ?? []);
  return (
    <QueryClientProvider client={qc}>
      <ToastProvider>
        <div data-world="tabletop" style={{ background: "var(--tt-ground)", padding: "var(--tt-s6)", maxWidth: 390 }}>
          <Story />
        </div>
      </ToastProvider>
    </QueryClientProvider>
  );
};

const meta = {
  component: Kudos,
  decorators: [providers],
  args: { org: "acme", slug: "platform", members, meId: "carrie" },
} satisfies Meta<typeof Kudos>;
export default meta;
type Story = StoryObj<typeof meta>;

/** The wall, newest first, with no count anywhere. */
export const Wall: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await expect(page.getByRole("heading", { name: "Kudos" })).toBeVisible();
    await expect(page.getByTestId("kudo-k1")).toBeVisible();
    await expect(page.getByText("Glad it helped.")).toBeVisible();
  },
};
export const WallDark: Story = { ...Wall, globals: { theme: "dark" } };
export const Empty: Story = {
  parameters: { wall: [] },
  play: async ({ canvasElement }) => {
    await expect(within(canvasElement).getByText("No kudos yet.")).toBeVisible();
  },
};
export const EmptyDark: Story = { ...Empty, globals: { theme: "dark" } };
/** A kudo addressed to you is a letter above the wall, not a row in it. */
export const Letter: Story = {
  parameters: { wall: wall, waiting: [kudo("k4", "sam", "carrie", "You covered the demo when I was out.", 5, { unread: true })] },
  play: async ({ canvasElement }) => {
    // The letter is written out as it lands, so the words arrive a moment after the note.
    await waitFor(() => expect(canvasElement).toHaveTextContent("You covered the demo when I was out."), { timeout: 4000 });
    // The note is set down before its Put away control takes focus.
    await waitFor(() => expect(within(canvasElement).getByRole("button", { name: /^Put it with the others/ })).not.toHaveAttribute("inert"), { timeout: 4000 });
  },
};
export const LetterDark: Story = { ...Letter, globals: { theme: "dark" } };
/** Opening the form puts focus on the recipients; Escape folds it back to the trigger. */
export const Form: Story = {
  play: async ({ canvasElement }) => {
    const page = within(canvasElement);
    await userEvent.click(page.getByRole("button", { name: "Thank someone" }));
    await expect(page.getByRole("group", { name: "To" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Give kudos" })).toBeDisabled();
  },
};
export const FormDark: Story = { ...Form, globals: { theme: "dark" } };
