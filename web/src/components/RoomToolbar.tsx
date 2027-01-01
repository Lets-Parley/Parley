import type { ReactNode } from "react";
import { useMotionPreference } from "../lib/motionPreference";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { buttonPrimary, buttonQuiet } from "./Modal";
import { createPortal } from "react-dom";
import { useRoomHeader } from "../lib/roomHeader";
import { useTheme } from "../lib/ui";


/** Renders into the shell's header actions when there is one. */
function InRoomHeader({ children }: { children: ReactNode }) {
  const header = useRoomHeader();
  return header?.slot ? createPortal(children, header.slot) : <>{children}</>;
}

export type RoomKind = "poker" | "standup" | "retro";
export type RoomAction = "csv" | "handoff" | "end" | "sound";

const paths = {
  link: "M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2L10 5.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1.1-1.1",
  present: "M4.5 4h11A1.5 1.5 0 0 1 17 5.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 11.5v-6A1.5 1.5 0 0 1 4.5 4zM8.5 7l3 1.5-3 1.5zM10 13v3M7 16.5h6",
  volume: "M4 8h2.5L10 5v10l-3.5-3H4zM13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.5 6.5 0 0 1 0 9",
  mute: "M4 8h2.5L10 5v10l-3.5-3H4zM13 8l4 4M17 8l-4 4",
  monitor: "M3.5 4.5h13v9h-13zM7.5 16.5h5M10 13.5v3",
  moon: "M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z",
  sun: "M13.2 10a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 0 1 6.4 0zM10 2.5v1.6M10 15.9v1.6M2.5 10h1.6M15.9 10h1.6M4.7 4.7l1.1 1.1M14.2 14.2l1.1 1.1M4.7 15.3l1.1-1.1M14.2 5.8l1.1-1.1",
  more: "M5 8.9a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zM10 8.9a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2zM15 8.9a1.1 1.1 0 1 1 0 2.2 1.1 1.1 0 0 1 0-2.2z",
  download: "M10 4v8M6.5 8.5 10 12l3.5-3.5M4.5 15.5h11",
  sparkle: "M10 3v3M10 14v3M3 10h3M14 10h3M5.4 5.4l2 2M12.6 12.6l2 2M5.4 14.6l2-2M12.6 7.4l2-2",
  baton: "M13.2 10a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 0 1 6.4 0zM16.5 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z",
  flag: "M5 17V4M5 4h9l-2 3.5 2 3.5H5",
};
const Icon = ({ d, filled = false }: { d: string; filled?: boolean }) => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill={filled ? "currentColor" : "none"} stroke={filled ? "none" : "currentColor"} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
/** A trailing on/off switch drawn from the row's aria-checked. */
export const MenuSwitch = () => <span aria-hidden="true" className="tt-switch ml-auto" />;
const Switch = MenuSwitch;

const ghost = buttonQuiet + " tt-btn-ghost";

/**
 * The shared room header tools, in the prototype's order: Invite (when
 * `onInvite` is given), Present (poker and standup only; retro has no
 * shared-screen view yet), Sounds, Theme (when `onToggleTheme` is given; the
 * icon shows the theme it switches to), and a Room options menu with Export
 * CSV, Celebration animations, and for whoever runs the room Hand off and End. On
 * phones Present and Sounds move into the menu and Theme is hidden. Celebration animations
 * (off means calm) is the app-wide motion preference; theme and invite state live with the page.
 */
export function RoomToolbar({
  kind,
  presentHref,
  soundOn,
  canManage,
  onAction,
  onInvite,
  onToggleTheme,
  isDark = false,
  canExport = true,
  canHandOff = true,
  menuLabel,
  people,
  settings,
  board,
  menuFooter,
  present: presentable = true,
}: {
  kind: RoomKind;
  presentHref: string;
  /** Absent: this viewer has no sound setting, and the Sounds tools are hidden. */
  soundOn?: boolean;
  canManage: boolean;
  onAction: (action: RoomAction) => void;
  onInvite?: () => void;
  onToggleTheme?: () => void;
  isDark?: boolean;
  /** False for a viewer the server refuses the export, such as a link guest. */
  canExport?: boolean;
  /** False where the room cannot change hands, such as the demo. End room stays. */
  canHandOff?: boolean;
  /** Visible text on the options trigger, when another menu sits beside it. */
  menuLabel?: string;
  people?: { count: number; open: () => void };
  /** More on/off rows for the room, listed with Celebration animations. */
  settings?: ReactNode;
  board?: { frozen: boolean; busy: boolean; toggle: () => void; deleted?: () => void };
  /** A note under the options menu, such as a keyboard hint. */
  menuFooter?: ReactNode;
  /** False where this room has nothing to put on a shared screen. */
  present?: boolean;
}) {
  const { reduced, calm, setCalm } = useMotionPreference();
  // In a session page the toolbar lives in the shell's header, which also
  // hands it the page's Invite and the viewer's notification sounds.
  const header = useRoomHeader();
  // In the header it sits apart from the room's other menus, so it needs no word.
  const label = header?.slot ? undefined : menuLabel;
  const sound = soundOn !== undefined ? { on: soundOn, toggle: () => onAction("sound") } : header?.sound;
  // In the header the toolbar owns the app theme, so it sits before the menu.
  const theme = useTheme();
  // In the header it is the top bar's switch: it shows the theme in use and
  // cycles the same way (useTheme's next). Outside, the host passes its own.
  const dark = header?.slot ? theme.isDark : isDark;
  const toggleTheme = header?.slot ? theme.cycle : onToggleTheme;
  const themeName = header?.slot ? `Theme: ${theme.theme}. Switch to ${theme.next} theme` : dark ? "Switch to light theme" : "Switch to dark theme";
  const themeIcon = header?.slot ? { system: paths.monitor, light: paths.sun, dark: paths.moon }[theme.theme] : dark ? paths.sun : paths.moon;
  const canPresent = presentable && (kind === "poker" || kind === "standup");
  const present = { href: presentHref, target: "_blank", rel: "noopener" };
  return (
    <InRoomHeader>
    <div className="flex items-center gap-1" data-room-tools="" data-room-kind={kind}>
      {header?.lead}
      {people && (
        <button type="button" className={ghost + " tt-wide-only"} onClick={people.open}>
          People · {people.count}
        </button>
      )}
      {onInvite && (
        <button type="button" className={buttonPrimary} onClick={onInvite}>
          <Icon d={paths.link} />
          <span>Invite</span>
        </button>
      )}
      {canPresent && (
        <a className={ghost + " tt-wide-only"} {...present} aria-label="Present on a shared screen (opens a new tab)">
          <Icon d={paths.present} />
          <span>Present</span>
        </a>
      )}
      {sound && <button type="button" className={ghost + " tt-btn-icon tt-wide-only"} aria-label={sound.label ?? "Sounds"} data-tip="Sounds" aria-pressed={sound.on} aria-disabled={sound.busy || undefined} onClick={sound.toggle}>
        <Icon d={sound.on ? paths.volume : paths.mute} />
      </button>}
      {toggleTheme && (
        <button type="button" className={ghost + " tt-btn-icon tt-wide-only"} aria-label={themeName} data-tip={themeName} onClick={toggleTheme}>
          <Icon d={themeIcon} />
        </button>
      )}
      <ActionMenu
        label="Room options"
        triggerTip={label ? undefined : "Room options"}
        trigger={label ? <><span>{label}</span><Icon d={paths.more} filled /></> : <Icon d={paths.more} filled />}
        triggerClassName={ghost + (label ? "" : " tt-btn-icon")}
        footer={menuFooter}
        menu
      >
        {(close) => (
          <>
            {canPresent && (
              <a className={menuItem + " tt-phone-only"} {...present} onClick={close}>
                <Icon d={paths.present} />
                Present
              </a>
            )}
            {canExport && (
              <button type="button" className={menuItem} onClick={() => (close(), onAction("csv"))}>
                <Icon d={paths.download} />
                Export CSV
              </button>
            )}
            {people && <MenuDivider />}
            {sound && (
              <button type="button" role="menuitemcheckbox" className={menuItem + " tt-phone-only"} aria-checked={sound.on} aria-disabled={sound.busy || undefined} onClick={sound.toggle}>
                <Icon d={sound.on ? paths.volume : paths.mute} />
                Sounds
                <Switch />
              </button>
            )}
            {toggleTheme && (
              <button type="button" className={menuItem + " tt-phone-only"} onClick={() => (close(), toggleTheme())}>
                <Icon d={header?.slot ? { system: paths.monitor, light: paths.sun, dark: paths.moon }[theme.next] : dark ? paths.sun : paths.moon} />
                {header?.slot ? `${theme.next[0].toUpperCase()}${theme.next.slice(1)} theme` : dark ? "Light theme" : "Dark theme"}
              </button>
            )}
            {settings}
            {canManage && board && <>
              <button type="button" className={menuItem} disabled={board.busy} onClick={() => { close(); board.toggle(); }}>
                {board.frozen ? "Unfreeze board" : "Freeze board"}
              </button>
              {board.deleted && <button type="button" className={menuItem} onClick={() => { close(); board.deleted?.(); }}>Deleted items…</button>}
            </>}
            <button
              type="button"
              role="menuitemcheckbox"
              className={menuItem}
              aria-checked={!calm}
              aria-disabled={reduced || undefined}
              onClick={() => !reduced && setCalm(!calm)}
            >
              <Icon d={paths.sparkle} />
              {reduced ? "Celebration animations · off (system setting)" : "Celebration animations"}
              <Switch />
            </button>
            {canManage && (
              <>
                <MenuDivider />
                {people && (
                  <button type="button" className={menuItem} onClick={() => (close(), people.open())}>
                    Manage people…
                  </button>
                )}
                {canHandOff && (
                  <button type="button" className={menuItem} onClick={() => (close(), onAction("handoff"))}>
                    <Icon d={paths.baton} />
                    Hand off the room…
                  </button>
                )}
                {people && <MenuDivider />}
                <button type="button" className={menuItem + " tt-menu-item-danger"} onClick={() => (close(), onAction("end"))}>
                  <Icon d={paths.flag} />
                  End room
                </button>
              </>
            )}
          </>
        )}
      </ActionMenu>
    </div>
    </InRoomHeader>
  );
}
