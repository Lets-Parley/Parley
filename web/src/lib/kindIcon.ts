import { createContext } from "react";
import type { SpaceView } from "./api";
import type { TtIconName } from "../components/TtIcon";

/** The Tabletop tile for each first-party room kind; plugins fall back to the catalog mark. */
export const KIND_ICON: Record<string, TtIconName> = { poker: "k-poker", standup: "k-standup", "core.retro": "k-retro", "core.board": "k-board" };

export const KindOptions = createContext<SpaceView["kindOptions"]>(undefined);
