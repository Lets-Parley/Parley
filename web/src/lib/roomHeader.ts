import { createContext, useContext, type ReactNode } from "react";

/**
 * What the session page hands the room's toolbar: the shell's header slot to
 * render into, the controls it owns (Invite, and the audio recovery button),
 * and the viewer's notification sounds. Outside a session page (stories, room
 * tests) there is none, and the toolbar renders where it stands.
 */
export type RoomHeader = {
  slot: HTMLElement | null;
  lead?: ReactNode;
  sound?: { on: boolean; toggle: () => void; label?: string; busy?: boolean };
};

export const RoomHeaderContext = createContext<RoomHeader | null>(null);

export const useRoomHeader = () => useContext(RoomHeaderContext);
