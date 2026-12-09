import { useMotionPreference } from "../lib/motionPreference";
import { ActionMenu, MenuDivider, menuItem } from "./ActionMenu";
import { buttonQuiet } from "./Modal";

export type RoomKind = "poker" | "standup" | "retro";
export type RoomAction = "csv" | "handoff" | "end" | "sound";

/**
 * The shared room header tools: Present (poker and standup only; retro has no
 * shared-screen view yet), Sounds, and a Room options menu with Export CSV,
 * Calm celebrations, and for whoever runs the room Hand off and End.
 * Calm is the app-wide motion preference; the rest go to `onAction`.
 */
export function RoomToolbar({
  kind,
  presentHref,
  soundOn,
  canManage,
  onAction,
}: {
  kind: RoomKind;
  presentHref: string;
  soundOn: boolean;
  canManage: boolean;
  onAction: (action: RoomAction) => void;
}) {
  const { reduced, calm, setCalm } = useMotionPreference();
  const small = buttonQuiet + " shrink-0 px-3 py-1.5 text-[12px]";
  return (
    <div className="flex items-center gap-2">
      {(kind === "poker" || kind === "standup") && (
        <a className={small} href={presentHref} target="_blank" rel="noopener" aria-label="Present on a shared screen (opens a new tab)">
          Present
        </a>
      )}
      <button type="button" className={small} aria-pressed={soundOn} onClick={() => onAction("sound")}>
        Sounds
      </button>
      <ActionMenu label="Room options" trigger="Room options" triggerClassName={small} menu>
        {(close) => (
          <>
            <button type="button" className={menuItem} onClick={() => (close(), onAction("csv"))}>
              Export CSV
            </button>
            <button
              type="button"
              className={menuItem}
              aria-pressed={calm}
              disabled={reduced}
              title={reduced ? "Your system already asks for reduced motion" : undefined}
              onClick={() => setCalm(!calm)}
            >
              Calm celebrations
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
