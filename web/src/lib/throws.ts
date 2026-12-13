import { createContext, useContext } from "react";
import type { Person } from "./api";
import type { SeatEmote } from "./socket";
import type { ReceivedReaction } from "./useSession";

export const EMOTE_LABELS: Record<SeatEmote, string> = {
  "thumbs-up": "Thumbs up",
  party: "Party",
  laugh: "Laugh",
  thinking: "Thinking",
  heart: "Heart",
};

export type Throws = {
  meId: string;
  /** Full person by id, for names and opt-outs. */
  people: Map<string, Person>;
  /** Seats open their menu: the room is live and this is not the Present screen. */
  interactive: boolean;
  muted: Set<string>;
  toggleMute: (id: string) => void;
  optedOut: boolean;
  /** The room's throws switch, and whether you may flip it (the facilitator). */
  throwsOn: boolean;
  canSwitch: boolean;
  setThrowsOn: (on: boolean) => void;
  setOptedOut: (on: boolean) => void;
  /** Whether the live region also says throws that do not involve you; the setter is absent for link guests. */
  announceOthers: boolean;
  setAnnounceOthers?: (on: boolean) => void;
  lastEmote: SeatEmote | null;
  /** Throw at `to` (yourself for a self emote). Resolves null when sent, else what to say. */
  send: (to: string, emote: SeatEmote) => Promise<string | null>;
  reactions: ReceivedReaction[];
  /** The stage registers where confirmations of what you did are said; null unregisters. */
  listen: (say: ((text: string) => void) | null) => void;
};

export const ThrowsContext = createContext<Throws | null>(null);

export const useThrows = () => useContext(ThrowsContext);

/** Full name, or the fallback when the roster does not know the person. */
export const fullName = (t: Throws | null, id: string, fallback = "Someone") => t?.people.get(id)?.name ?? fallback;
export const firstName = (name: string) => name.split(/\s+/)[0];
