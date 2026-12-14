import { Link } from "react-router-dom";
import { DeadEnd } from "./DeadEnd";
import { buttonLead } from "./Modal";

/**
 * Asks a signed-in person outside an org whether an invite should make them a
 * member of it. The org's name comes from the server's preview, which answers
 * only once the invite has checked out.
 */
export function EnrollOffer({
  orgName,
  spaceName,
  error,
  busy,
  onJoin,
}: {
  orgName: string;
  spaceName: string;
  error?: string;
  busy?: boolean;
  onJoin: () => void;
}) {
  return (
    <DeadEnd
      title={`Join ${orgName}?`}
      why={`This invite to ${spaceName} also makes you a member of ${orgName}. You'll see its spaces listed for members and can enter any that has no join code.`}
      home={false}
    >
      {error && <p role="alert" className="text-sm text-(color:--tt-stop)">{error}</p>}
      <button type="button" data-lead="" className={buttonLead + " mt-2"} disabled={busy} onClick={onJoin}>
        Join {orgName}
      </button>
      <Link to="/" className="text-sm text-(color:--tt-ink-soft) underline underline-offset-4">
        Not now
      </Link>
    </DeadEnd>
  );
}

/** Where a refused invite lands, by the server's refusal code. */
export function EnrollDeadEnd({ kind, spaceName }: { kind: "refused" | "stale" | "expired"; spaceName: string }) {
  if (kind === "stale") {
    return (
      <DeadEnd
        title="This invite link is out of date"
        why={`The join code for ${spaceName} has changed. Ask whoever invited you for a new link.`}
      />
    );
  }
  if (kind === "expired") {
    return (
      <DeadEnd
        title="This invite expired while you signed in"
        why="Open the invite link again and it will pick up where you left off."
      />
    );
  }
  return (
    <DeadEnd
      title="This invite can't make you a member"
      why="The org it belongs to doesn't add people by invite. Ask one of its admins to add you, then open the link again."
    />
  );
}
