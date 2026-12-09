import type { ReactNode } from "react";
import { useMotionPreference } from "../lib/motionPreference";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { buttonPrimary, buttonQuiet } from "./Modal";

export type RoomKind = "poker" | "standup" | "retro";
export type RoomAction = "csv" | "handoff" | "end" | "sound";

const paths = {
  link: "M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2L10 5.8M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l1.1-1.1",
  present: "M4.5 4h11A1.5 1.5 0 0 1 17 5.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 11.5v-6A1.5 1.5 0 0 1 4.5 4zM8.5 7l3 1.5-3 1.5zM10 13v3M7 16.5h6",
  volume: "M4 8h2.5L10 5v10l-3.5-3H4zM13 7.5a3.5 3.5 0 0 1 0 5M15 5.5a6.5 6.5 0 0 1 0 9",
  mute: "M4 8h2.5L10 5v10l-3.5-3H4zM13 8l4 4M17 8l-4 4",
  moon: "M15.5 12.5A6 6 0 0 1 7.5 4.5a6 6 0 1 0 8 8z",
};
const Icon = ({ d }: { d: string }) => (
  <svg aria-hidden="true" viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);

/**
 * The shared room header tools, in the prototype's order: Invite (when
 * `onInvite` is given), Present (poker and standup only; retro has no
 * shared-screen view yet), Sounds, Theme (when `onToggleTheme` is given), and
 * a Room options menu with Export CSV, Calm celebrations, and for whoever runs
 * the room Hand off and End. Calm is the app-wide motion preference; theme and
 * invite state live with the page.
 */
export function RoomToolbar({
  kind,
  presentHref,
  soundOn,
  canManage,
  onAction,
  onInvite,
  onToggleTheme,
}: {
  kind: RoomKind;
  presentHref: string;
  soundOn: boolean;
  canManage: boolean;
  onAction: (action: RoomAction) => void;
  onInvite?: () => void;
  onToggleTheme?: () => void;
}) {
  const { reduced, calm, setCalm } = useMotionPreference();
  const small = " shrink-0 gap-1.5 px-3 py-1.5 text-[12px]";
  const label = (icon: string, text: ReactNode) => (
    <>
      <Icon d={icon} />
      <span>{text}</span>
    </>
  );
  return (
    <div className="flex items-center gap-2">
      {onInvite && (
        <button type="button" className={buttonPrimary + small} onClick={onInvite}>
          {label(paths.link, "Invite")}
        </button>
      )}
      {(kind === "poker" || kind === "standup") && (
        <a className={buttonQuiet + small} href={presentHref} target="_blank" rel="noopener" aria-label="Present on a shared screen (opens a new tab)">
          {label(paths.present, "Present")}
        </a>
      )}
      <button type="button" className={buttonQuiet + small} aria-pressed={soundOn} onClick={() => onAction("sound")}>
        {label(soundOn ? paths.volume : paths.mute, "Sounds")}
      </button>
      {onToggleTheme && (
        <button type="button" className={buttonQuiet + small} onClick={onToggleTheme}>
          {label(paths.moon, "Theme")}
        </button>
      )}
      <ActionMenu label="Room options" trigger="Room options" triggerClassName={buttonQuiet + small} menu>
        {(close) => (
          <>
            <button type="button" className={menuItem} onClick={() => (close(), onAction("csv"))}>
              Export CSV
            </button>
            <button
              type="button"
              role="menuitemcheckbox"
              className={menuItem}
              aria-checked={calm}
              aria-disabled={reduced || undefined}
              onClick={() => !reduced && setCalm(!calm)}
            >
              {reduced ? "Calm celebrations · on (system setting)" : "Calm celebrations"}
            </button>
            {canManage && (
              <>
                <MenuDivider />
                <button type="button" className={menuItem} onClick={() => (close(), onAction("handoff"))}>
                  Hand off the room…
                </button>
                <button type="button" className={menuItem + " text-stop hover:text-stop"} onClick={() => (close(), onAction("end"))}>
                  End room
                </button>
              </>
            )}
          </>
        )}
      </ActionMenu>
    </div>
  );
}
