import { spaceApi } from "../lib/paths";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api, errorText, type Envelope, type Person, type SpaceView } from "../lib/api";
import { safeDisplayName } from "../lib/displayName";
import { Avatar } from "../components/Avatar";
import { Modal, buttonQuiet, buttonDanger, labelClass } from "../components/Modal";

function participantName(person: Person) {
  return safeDisplayName(person.name) + (person.guest ? " (guest)" : "");
}

export function PokerPeople({ env, votes, handoffOnly, onRemove, onClose }: {
  env: Envelope;
  votes?: string[];
  handoffOnly: boolean;
  onRemove: (id: string) => void;
  onClose: () => void;
}) {
  const [pending, setPending] = useState("");
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  // SessionPage keeps the space roster. The room also remembers former voters.
  const { data: space } = useQuery<SpaceView>({
    queryKey: ["space", env.orgSlug, env.spaceSlug],
    queryFn: () => api<SpaceView>("GET", spaceApi(env.orgSlug, env.spaceSlug)),
    enabled: Boolean(env.orgSlug && env.spaceSlug),
    refetchOnMount: "always",
    retry: false,
  });
  const candidates = env.participants.filter((p) => !p.guest && p.userId !== env.facilitatorId &&
    (!space?.members || space.members.some(member => member.userId === p.userId)));
  const people = handoffOnly ? candidates : env.participants;

  async function transfer(person: Person) {
    if (pending) return;
    setPending(person.userId);
    setFailure(null);
    try {
      await api("POST", `/api/sessions/${env.id}/facilitator`, { userId: person.userId });
      onClose();
    } catch (e) {
      setFailure({ id: person.userId, message: errorText(e) });
      setPending("");
    }
  }

  return (
    <Modal title={handoffOnly ? "Hand the room to someone else" : "People in this room"} width="34rem" onClose={pending ? undefined : onClose}>
      <p className="mt-2 text-sm text-(color:--tt-ink-soft)">
        {candidates.length ? "Handing off gives that person control of the room immediately." : "Nobody else can take over yet."}
      </p>
      <ul className="mt-3 divide-y divide-(color:--tt-line)">
        {people.map((person) => {
          const facilitator = person.userId === env.facilitatorId;
          const role = person.spectator ? "Spectator" : votes ? votes.includes(person.userId) ? "Voted" : "No vote" : "Voter";
          const name = participantName(person);
          return (
            <li key={person.userId} className="flex flex-wrap items-center gap-2 py-2">
              <Avatar name={person.name} hue={person.avatarHue} icon={person.avatarIcon} size="sm" decorative />
              <div className="min-w-0 flex-1 basis-36">
                <p className="text-sm font-semibold wrap-anywhere">{name}</p>
                <p className="text-xs text-(color:--tt-ink-soft)">
                  {facilitator && "Facilitator · "}{role} · {env.presence.includes(person.userId) ? "Here" : "Away"}
                </p>
              </div>
              {!facilitator && (
                <div className="ml-auto flex flex-wrap gap-1">
                  {candidates.includes(person) && (
                    <button type="button" disabled={Boolean(pending)} className={buttonQuiet} aria-label={`Hand off to ${name}`} onClick={() => void transfer(person)}>
                      Hand off
                    </button>
                  )}
                  {!handoffOnly && (
                    <button type="button" disabled={Boolean(pending)} className={buttonQuiet} aria-label={`Remove ${name}`} onClick={() => onRemove(person.userId)}>
                      Remove
                    </button>
                  )}
                </div>
              )}
              {pending === person.userId && <p className="w-full" role="status">Handing off…</p>}
              {failure?.id === person.userId && (
                <p className="tt-alert w-full" role="alert">Couldn’t hand off to {name}. {failure.message}</p>
              )}
            </li>
          );
        })}
      </ul>
      {failure && !people.some((p) => p.userId === failure.id) && (
        <p className="tt-alert" role="alert">Couldn’t hand off the room. {failure.message}</p>
      )}
    </Modal>
  );
}

export function RemoveParticipant({ target, sessionId, onClose, onRemoved }: {
  target: Person;
  sessionId: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const message = draft.trim();
  const tooLong = new TextEncoder().encode(message).length > 123;

  async function remove() {
    if (tooLong || pending) return;
    setPending(true);
    setFailure("");
    try {
      await api("POST", `/api/sessions/${sessionId}/participants/${target.userId}/remove`, { message });
      onClose();
      onRemoved();
    } catch (e) {
      setFailure(errorText(e));
      setPending(false);
    }
  }

  return (
    <Modal title={`Remove ${participantName(target)} from the room?`} onClose={pending ? undefined : onClose}>
      <p className="mt-2 text-sm leading-relaxed text-(color:--tt-ink-soft)">
        This ends their seat in this meeting. Submitted votes still count.{" "}
        {target.guest ? "They can rejoin while their guest link is valid." : "Space access stays unchanged. Members can rejoin."}
      </p>
      <label className={labelClass} htmlFor="kick-message">Message if connected (optional)</label>
      <textarea id="kick-message" value={draft} disabled={pending} onChange={(event) => setDraft(event.target.value)}
        maxLength={80} rows={2} placeholder="Wrong room — see you in the retro" className="tt-input tt-textarea"
        aria-invalid={tooLong} aria-describedby="kick-limit" />
      <p id="kick-limit" className="mt-1 text-right text-xs text-(color:--tt-ink-mute)">
        {tooLong ? "Shorten this message to fit 123 bytes. Some characters take several bytes." : `${draft.length}/80`}
      </p>
      {failure && <p role="alert" className="tt-alert">{failure}</p>}
      <div className="mt-5 flex justify-end gap-2.5">
        <button type="button" className={buttonQuiet} disabled={pending} data-autofocus onClick={onClose}>Keep them</button>
        <button type="button" data-lead="" className={buttonDanger} disabled={pending || tooLong} onClick={() => void remove()}>
          {pending ? "Removing…" : "Remove from room"}
        </button>
      </div>
    </Modal>
  );
}
