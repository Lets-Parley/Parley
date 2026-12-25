import { createContext, useContext, type PointerEvent } from "react";
import type { Move, Piece, RetroState } from "./RetroRoomModel";

export type Vote = "up" | "down" | "none";
export type Draft = {
  cardId: string; text: string; columnId: string;
  /** Authors were revealed while it was being saved, so the room asks first. */
  exposed?: boolean;
};
export type Question = { title: string; label: string; text: string; danger?: boolean; run: () => void };

/** What the room can do. One object for the room's life, so a vote redraws one note and not all of them. */
export type Board = {
  send: (name: string, body?: object) => Promise<boolean>;
  move: (move: Move) => void;
  vote: (cardId: string, way: Vote) => void;
  edit: (draft: Draft | null | ((now: Draft | null) => Draft | null)) => void;
  select: (cardId: string) => void;
  /** Start an action item from a note or group. */
  link: (id: string) => void;
  confirm: (question: Question) => void;
  grab: (e: PointerEvent<HTMLElement>, piece: Piece) => void;
  /** Name the open stack, or put the note back with null. False when the save failed. */
  nameStack: (title: string | null) => Promise<boolean>;
  /** What is typed for it, which outlives the form: the note under it may change lanes. */
  stackTitleRef: { current?: string };
};

/** The facts every part of the room reads, apart from the notes themselves. */
export type Room = Pick<RetroState, "columns" | "groups" | "stage" | "revealed"> & {
  /** The room has not ended. Controls stay on screen through a dropped connection. */
  open: boolean;
  /** Connected as well: actions can be sent. */
  live: boolean;
  lead: boolean;
  me: string;
};

export const BoardContext = createContext<Board | null>(null);
export const RoomContext = createContext<Room | null>(null);
export const useBoard = () => useContext(BoardContext)!;
export const useRoom = () => useContext(RoomContext)!;

/** What this tab knows and the server never says: your votes, and which notes it sent. */
export type Memory = { votes: Record<string, Vote>; mine: Record<string, true> };

export function recall<T>(key: string, blank: T): T {
  try {
    return JSON.parse(sessionStorage.getItem(key) ?? "null") as T ?? blank;
  } catch {
    return blank;
  }
}
export function keep(key: string, value: unknown) {
  try {
    sessionStorage.setItem(key, JSON.stringify(value));
  } catch { /* Storage is off: this tab forgets on reload. */ }
}
