import { Link } from "react-router-dom";
import { DeadEnd } from "./DeadEnd";
import { buttonLead } from "./Modal";

/**
 * Asks a signed-in person outside an org whether an invite should make them a
 * member of it. `spaceName` is the space a space or room invite also seats
 * them in; an org's own invite has none. The org's name comes from the server's preview, which answers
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
  spaceName?: string;
  error?: string;
  busy?: boolean;
  onJoin: () => void;
}) {
  return (
    <DeadEnd
      title={`Join ${orgName}?`}
      why={`${spaceName ? `This invite to ${spaceName} also makes` : "This invite makes"} you a member of ${orgName}. You'll see its spaces listed for members, can enter any that has no join code, and can create spaces there.`}
      home={false}
    >
      {error && <p role="alert" className="text-sm text-(color:--tt-stop)">{error}</p>}
      <button type="button" data-lead="" className={buttonLead + " mt-2 h-auto! max-w-full py-2! whitespace-normal"} disabled={busy} onClick={onJoin}>
        Join {orgName}
      </button>
      <Link to="/" className="inline-flex min-h-11 items-center text-sm text-(color:--tt-ink-soft) underline underline-offset-4">
        Not now
      </Link>
    </DeadEnd>
  );
}

/** Where a refused invite lands, by the server's refusal code. */
export function EnrollDeadEnd({ kind, spaceName }: { kind: "refused" | "stale" | "expired" | "dead" | "missing"; spaceName?: string }) {
  // An org invite's one dead end: the server never says which reason it was.
  if (kind === "dead") {
    return (
      <DeadEnd
        title="This invite link doesn't work"
        why="It may have been replaced or turned off. Check that you copied the whole link, or ask whoever sent it for a new one."
      />
    );
  }
  // Nothing was refused: a refresh, or Back, came without the link's token.
  if (kind === "missing") {
    return (
      <DeadEnd
        title="Open your invite link again"
        why="This page no longer has your invite. Open the link you were sent to pick up where you left off."
      />
    );
  }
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
        title="This invite timed out"
        why="Invites are good for a few minutes once opened. Open the invite link again to pick up where you left off."
      />
    );
  }
  return (
    <DeadEnd
      title="This invite can't make you a member"
      why="It can't add you to the org it belongs to. Ask one of that org's admins to add you, then open the link again."
    />
  );
}
