import { DeadEnd } from "../components/DeadEnd";
import { JoinCodeBox } from "../components/JoinCodeBox";

/**
 * The catch-all route, and what a dead /s/{slug} link lands on. "No such
 * space" and "not yours" are one answer, so the page never confirms a space
 * exists; a join code is the way in either way.
 */
export function NotFoundPage() {
  return (
    <DeadEnd
      title="Page not found"
      why="It doesn’t exist, or nobody has invited you yet. A join code or an invite link gets you in."
    >
      <JoinCodeBox />
    </DeadEnd>
  );
}
