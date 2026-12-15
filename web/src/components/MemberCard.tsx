import { useNavigate } from "react-router-dom";
import type { Person } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import { Avatar } from "./Avatar";
import { Modal } from "./Modal";

/**
 * Who is that, and can I go sit with them? Presence comes from the space
 * roster, so the card only ever claims a seat the server actually sees.
 */
export function MemberCard({
  member,
  isYou,
  activeSessionId,
  onThank,
  onClose,
}: {
  member: Person;
  isYou: boolean;
  activeSessionId?: string;
  /** Opens the kudos form addressed to this person; absent where there is no wall. */
  onThank?: () => void;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const at = member.at;
  // Both undefined must not read as "same session" — a member with no seat is
  // not sitting at the table you happen to be looking at.
  const here = !!at && at.sessionId === activeSessionId;

  const where = isYou
    ? at
      ? `you · ${at.title}`
      : "you"
    : at
      ? here
        ? `in this room now`
        : at.title
      : "not in a room right now";
  const name = safeDisplayName(member.name);

  return (
    <Modal title={name} onClose={onClose} width="300px">
      <div className="flex items-center gap-3">
        <Avatar
          name={name}
          hue={member.avatarHue}
          icon={member.avatarIcon}
          size="md"
        />
        <p className="tt-sub">{where}</p>
      </div>

      <div className="mt-4 flex flex-col gap-2">
        {at && !here && !isYou ? (
          <button
            data-lead=""
            className="tt-btn tt-btn-piece touch-hit"
            onClick={() => {
              onClose();
              navigate(`/session/${at.sessionId}`);
            }}
          >
            Join {at.title}
          </button>
        ) : (
          <p className="tt-note justify-center">
            {isYou ? "That's you" : here ? "Already in this room" : "Nothing to join yet"}
          </p>
        )}
        {onThank && (
          <button type="button" className="tt-btn tt-btn-quiet touch-hit" onClick={() => { onClose(); onThank(); }}>
            Thank {name}
          </button>
        )}
        {(member.spectator || (at && !here && !isYou)) && (
          <p className="tt-sub text-pretty">
            {member.spectator
              ? "At the rail this round — watching, no hand."
              : "You can only join rooms in spaces you're a member of."}
          </p>
        )}
      </div>
    </Modal>
  );
}
