import { useEffect, useRef, type ReactNode } from "react";
import type { SeatEmote } from "../lib/socket";
import { squash } from "../lib/motion";
import { Avatar } from "./Avatar";

const EMOTE_FACES: Record<SeatEmote, [glyph: string, label: string]> = {
  "thumbs-up": ["👍", "thumbs up"],
  party: ["🎉", "party"],
  laugh: ["😂", "laughing"],
  thinking: ["🤔", "thinking"],
  heart: ["❤️", "heart"],
};

/**
 * A person at the table: avatar, name, what they are doing, and the emote
 * slot. `emote.id` changes per frame, so the same emote sent twice lands
 * twice; the landing is the shared squash, skipped under reduced motion.
 */
export function Seat({
  name,
  hue,
  icon,
  state,
  me = false,
  offline = false,
  emote,
  children,
}: {
  name: string;
  hue: number;
  icon?: string;
  state?: string;
  me?: boolean;
  offline?: boolean;
  emote?: { emote: SeatEmote; id: number } | null;
  /** The seat's card, usually a PlayingCard. */
  children?: ReactNode;
}) {
  const emoteRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (emote && emoteRef.current) void squash(emoteRef.current);
  }, [emote]);
  const shownState = offline ? "Offline" : state;
  return (
    <div data-seat data-me={me || undefined}>
      <span data-seat-av className="relative">
        <Avatar name={name} hue={hue} icon={icon} size="lg" dim={offline} decorative />
        {emote && (
          <span ref={emoteRef} key={emote.id} data-emote role="img" aria-label={`${name}: ${EMOTE_FACES[emote.emote][1]}`}>
            {EMOTE_FACES[emote.emote][0]}
          </span>
        )}
      </span>
      <span data-seat-name>
        {name}
        {me && " (you)"}
      </span>
      {shownState && <span data-seat-state>{shownState}</span>}
      {children}
    </div>
  );
}
