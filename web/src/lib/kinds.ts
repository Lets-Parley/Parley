import { lazy, type ComponentType, type ReactNode } from "react";
import type { Deck, Envelope, Me } from "./api";
import type { CursorFeed } from "./useSession";
import type { ConnectionStatus } from "./socket";

// Loaded on demand: every page imports this module for labels, so a static
// import would put both rooms in the front page's entry chunk.
const PokerRoom = lazy(() =>
  import("../pages/PokerRoom").then((m) => ({ default: m.PokerRoom })),
);
const RetroRoom = lazy(() =>
  import("../pages/RetroRoom").then((m) => ({ default: m.RetroRoom })),
);
const BoardRoom = lazy(() =>
  import("../pages/BoardRoom").then((m) => ({ default: m.BoardRoom })),
);
const StandupRoom = lazy(() =>
  import("../pages/StandupRoom").then((m) => ({ default: m.StandupRoom })),
);

/**
 * `guest` marks a viewer holding a signed link: bound to this room, never the
 * facilitator, and refused the export and the spectator toggle. A room must not
 * offer a control the server will answer 403 to.
 */
export type RoomProps = {
  env: Envelope;
  me: Me;
  status?: ConnectionStatus;
  guest?: boolean;
  /** Why you were removed from the room, when the facilitator said. */
  kickReason?: string;
  /** Somebody else was removed. Re-fired per removal, never per render. */
  kicked?: { userId: string; seq: number } | null;
  /** The people here, for a room that seats them at its own table. */
  seats?: ReactNode;
  cursors?: CursorFeed;
  deletedItemsOpen?: boolean;
  onCloseDeletedItems?: () => void;
  /** This is the first board after a reconnect: what it shows is not news. */
  catchUp?: boolean;
};

/**
 * A deck as a session config carries it: the cards themselves, not a row id.
 * A session stores what it was created with, so editing or deleting the deck
 * it came from can never change the cards under votes already cast.
 */
export type DeckValue = { name: string; values: string[]; ordinal: boolean };

/** What a create-dialog field can put in the config document. */
export type ConfigValue = string | boolean | number | DeckValue;

/** One choice in a field: what it is called, what it looks like, what it sets. */
export type FieldOption = {
  id: string;
  name: string;
  sample: string[];
  /** One plain line under the name. Shown instead of the sample chips, for an
      option whose sample would be words dressed as code tokens. */
  caption?: string;
  value: ConfigValue;
};

/**
 * One create-dialog field: the built-in options, one of them the default, and
 * optionally a space-scoped source appended after them. The built-ins stay a
 * typed module; only the space's own rows are fetched.
 */
export type FieldSpec = {
  key: string;
  label: string;
  options: FieldOption[];
  /** Where this field's space-owned options come from. */
  source?: "decks";
};

/**
 * A field's options for one space: its built-ins, then the space's own decks.
 * A field with no source is served unchanged, so the fieldless standup kind
 * and any future fixed field never trigger a fetch or a merge.
 */
export function fieldOptions(field: FieldSpec, decks: Deck[]): FieldOption[] {
  if (field.source !== "decks") return field.options;
  return [
    ...field.options,
    ...decks.map((d) => ({
      id: d.id,
      name: d.name,
      sample: d.cards.slice(0, 5),
      value: { name: d.name, values: d.cards, ordinal: d.ordinal },
    })),
  ];
}

/** Whether a config value is the one an option sets. Decks compare by cards. */
export function isChosen(current: ConfigValue | undefined, option: FieldOption): boolean {
  return JSON.stringify(current) === JSON.stringify(option.value);
}

/** A create-dialog boolean, defaulted off or on. */
export type ToggleSpec = {
  key: string;
  label: string;
  hint?: string;
  default: boolean;
};

/**
 * A create-dialog instant: entered in the viewer's own local time, sent as an
 * RFC 3339 instant. Always optional — left empty, the key is not sent at all.
 * `showWhen` hides it (and drops it from the config) unless another field
 * holds the given value, so a setting that only means something in one mode
 * is never sent in another.
 */
export type InstantSpec = {
  key: string;
  label: string;
  hint?: string;
  showWhen?: { key: string; value: ConfigValue };
};

/** Whether an instant field applies to the config as it stands. */
export function instantShown(spec: InstantSpec, config: Record<string, ConfigValue>): boolean {
  return !spec.showWhen || JSON.stringify(config[spec.showWhen.key]) === JSON.stringify(spec.showWhen.value);
}

/**
 * A create-dialog number, entered in a friendly unit and sent in the config's
 * own: `perUnit` converts (60 sends minutes as seconds). Hidden, and so not
 * sent, unless `showWhen` holds.
 */
export type StepperSpec = {
  key: string;
  label: string;
  hint?: string;
  min: number;
  max: number;
  step: number;
  default: number;
  perUnit: number;
  showWhen?: { key: string; value: ConfigValue };
};

/** Whether a stepper applies to the config as it stands. */
export function stepperShown(spec: StepperSpec, config: Record<string, ConfigValue>): boolean {
  return !spec.showWhen || JSON.stringify(config[spec.showWhen.key]) === JSON.stringify(spec.showWhen.value);
}

export type KindDef = {
  /** The wire id — what the server stores and the envelope carries. */
  id: string;
  /** Human label for the filter tabs and the create dialog. */
  label: string;
  /** Example title for the create dialog; absent, the dated default shows. */
  titlePlaceholder?: string;
  Room: ComponentType<RoomProps>;
  fields?: FieldSpec[];
  toggles?: ToggleSpec[];
  instants?: InstantSpec[];
  steppers?: StepperSpec[];
};

/**
 * A kind as the create dialog offers it. A plugin kind has no room in this
 * bundle and no fields: it is offered by its server display name, config {}.
 */
export type KindChoice = Omit<KindDef, "Room">;

/**
 * The built-in kinds, in the order they're offered. Built-in stays built-in:
 * this is a typed module, not a config file or a fetch — adding a kind means
 * adding an entry here alongside its room.
 */
export const KINDS: KindDef[] = [
  {
    id: "poker",
    label: "Poker",
    titlePlaceholder: "Sprint 43 planning",
    Room: PokerRoom,
    fields: [
      {
        key: "deck",
        label: "Deck",
        source: "decks",
        options: [
          { id: "fibonacci", name: "Fibonacci", sample: ["1", "2", "3", "5", "8"], value: "fibonacci" },
          { id: "modified-fibonacci", name: "Modified Fibonacci", sample: ["0", "½", "1", "2", "3"], value: "modified-fibonacci" },
          { id: "tshirt", name: "T-shirt", sample: ["XS", "S", "M", "L", "XL"], value: "tshirt" },
          { id: "powers-of-2", name: "Powers of 2", sample: ["1", "2", "4", "8", "16"], value: "powers-of-2" },
        ],
      },
    ],
    toggles: [
      {
        key: "autoReveal",
        label: "Auto-reveal when everyone has voted",
        hint: "Off by default — the facilitator Reveal button opens the round.",
        default: false,
      },
      {
        key: "openVoting",
        label: "Wait for everyone who has joined, even if they have dropped off",
        hint: "Open voting: the round waits for everyone who has joined, connected or not. Auto-reveal waits for them too.",
        default: false,
      },
      {
        key: "antics",
        label: "Table effects",
        hint: "Decorative effects on the table, like a tumbleweed when nobody has voted.",
        default: false,
      },
    ],
  },
  {
    id: "standup",
    label: "Standup",
    titlePlaceholder: "Daily sync",
    Room: StandupRoom,
    fields: [
      {
        key: "mode",
        label: "Mode",
        options: [
          { id: "sync", name: "Live round", sample: [], caption: "Everyone speaks in turn.", value: "sync" },
          { id: "async", name: "Async", sample: [], caption: "Answer any time before the cutoff.", value: "async" },
        ],
      },
    ],
    steppers: [
      {
        key: "secondsPerPerson",
        label: "Minutes per person",
        hint: "How long each turn runs before the clock reads Time.",
        min: 0.5,
        max: 10,
        step: 0.5,
        default: 1.5,
        perUnit: 60,
        showWhen: { key: "mode", value: "sync" },
      },
    ],
    instants: [
      {
        key: "closesAt",
        label: "Cutoff",
        hint: "Optional, in your local time. With none, the standup stays open until it is ended.",
        showWhen: { key: "mode", value: "async" },
      },
    ],
  },
  {
    id: "core.retro",
    label: "Retrospective",
    titlePlaceholder: "Sprint 43 retrospective",
    Room: RetroRoom,
  },
  {
    id: "core.board",
    label: "Whiteboard",
    titlePlaceholder: "Service map",
    Room: BoardRoom,
  },
];

/**
 * Exact-id lookup. A near-miss id ("pokerful") and a namespaced one
 * ("acme.retro") are both simply unknown — callers render an unavailable
 * state rather than falling through to some other kind's room.
 */
export function getKind(id: string): KindDef | undefined {
  return KINDS.find((k) => k.id === id);
}

/**
 * What to call a kind in the UI: a built-in's label, else the display name the
 * server sent with the thing being rendered, else the bare wire id. There is
 * no table of plugin kinds here: a name belongs to the data it came with.
 */
export function kindLabel(id: string, display?: string): string {
  const builtin = getKind(id);
  if (builtin) return builtin.label;
  const name = display || id;
  return name === "Retrospective" ? "Retrospective (plugin)" : name;
}

/** The config a new session of this kind starts with: each field's default. */
export function defaultConfig(kind: KindChoice): Record<string, ConfigValue> {
  return {
    ...Object.fromEntries((kind.fields ?? []).map((f) => [f.key, f.options[0].value])),
    ...Object.fromEntries((kind.toggles ?? []).map((t) => [t.key, t.default])),
  };
}
