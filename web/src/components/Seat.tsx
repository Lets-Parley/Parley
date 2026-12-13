import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { SEAT_EMOTES, type SeatEmote } from "../lib/socket";
import { motionReduced } from "../lib/motion";
import { Avatar } from "./Avatar";
import type { AvatarSize } from "../lib/avatar";
import { TableIcon } from "./TableIcon";
import { EMOTE_LABELS, firstName, fullName, useThrows } from "../lib/throws";

/** The seat menu: opens over 150ms. */
const MENU_IN_MS = 150;

/**
 * A person at the table: avatar, name and what they are doing. Inside a room
 * with throws (a ThrowsProvider), the avatar is a button that opens this
 * person's menu: throw an emoji at them, or react on your own seat.
 */
export function Seat({
  userId,
  name,
  hue,
  icon,
  state,
  me = false,
  facilitator = false,
  offline = false,
  avatarStyle,
  size = "lg",
  children,
}: {
  /** Whose seat: where reactions land, and whose menu the avatar opens. */
  userId?: string;
  name: string;
  hue: number;
  icon?: string;
  state?: string;
  me?: boolean;
  facilitator?: boolean;
  /** Dims the avatar; says "Offline" unless `state` says something else. */
  offline?: boolean;
  /** Style on the avatar's box, for table animations that move the face. */
  avatarStyle?: CSSProperties;
  /** The avatar's size: the shared screen seats people at xl. */
  size?: AvatarSize;
  /** The seat's card, usually a PlayingCard. */
  children?: ReactNode;
}) {
  const throws = useThrows();
  const shownState = state ?? (offline ? "Offline" : undefined);
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const noteId = useId();
  const optedOut = !!userId && (me ? !!throws?.optedOut : throws?.people.get(userId)?.acceptsThrows === false);
  const full = userId ? fullName(throws, userId, name) : name;
  // The table's state for you may already say "you": say it once.
  const rest = shownState?.split(" · ").filter((x) => x !== "you").join(", ");
  const status = me ? `you${rest ? `, ${rest.toLowerCase()}` : ""}` : shownState ?? "here";
  const face = <Avatar name={name} hue={hue} icon={icon} size={size} dim={offline} facilitator={facilitator} decorative />;
  return (
    <div data-seat data-me={me || undefined} data-open={open || undefined}>
      {throws?.interactive && userId ? (
        <span data-seat-av-wrap="" className="relative inline-flex">
          <button
            ref={button}
            type="button"
            data-seat-av
            data-avatar
            data-throw-anchor={userId}
            style={avatarStyle}
            aria-label={`${full}, ${status}`}
            aria-haspopup="menu"
            aria-expanded={open}
            aria-describedby={optedOut ? noteId : undefined}
            onClick={() => setOpen((o) => !o)}
          >
            {face}
            <span data-seat-chip="" aria-hidden="true"><TableIcon name="smile" /></span>
            {optedOut && <span data-seat-nothrow="" aria-hidden="true"><TableIcon name="no-throws" /></span>}
          </button>
          {optedOut && <span id={noteId} className="sr-only">Not taking throws</span>}
          {open && <SeatMenu userId={userId} me={me} label={`${full}, ${status}`} button={button} onClose={() => setOpen(false)} />}
        </span>
      ) : (
        <span data-seat-av data-avatar data-throw-anchor={userId} className="relative" style={avatarStyle}>
          {face}
        </span>
      )}
      {/* A word too long for the dense name column (#1266) earns a wider one, so it wraps in fewer lines. */}
      <span data-seat-name data-long-word={name.split(/\s+/).some((w) => w.length > 14) || undefined}>
        <span data-seat-name-text title={name}>{name}</span>
        {me && <span data-seat-dot aria-hidden="true" />}
        {facilitator && <span className="sr-only">, facilitator</span>}
      </span>
      {/* Always reserved, so seats with and without a state line up their cards. */}
      <span data-seat-state data-testid="seat-state">{shownState}</span>
      {children}
    </div>
  );
}

/**
 * One person's menu (role="menu"): the emoji row, then Mute; on your own seat
 * the emoji row, then "Don't allow throws at me". Opening focuses the last
 * emoji used, so a repeat is Enter, Enter. Arrows, Home and End move through
 * every item; Escape closes and returns focus to the seat; Tab closes.
 */
export function SeatMenu({ userId, me, label, button, onClose }: {
  userId: string;
  me: boolean;
  label: string;
  button: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}) {
  const throws = useThrows()!;
  const ref = useRef<HTMLDivElement>(null);
  const [say, setSay] = useState("");
  const first = firstName(fullName(throws, userId));
  const roomOff = !me && !throws.throwsOn;
  const blocked = roomOff || (!me && throws.people.get(userId)?.acceptsThrows === false);
  const close = useCallback((refocus: boolean) => {
    if (refocus) button.current?.focus();
    onClose();
  }, [button, onClose]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Kept 12px inside the felt (or the page); flips below the seat with no headroom.
    const region = el.closest("[data-felt]")?.getBoundingClientRect() ?? { left: 0, top: 0, right: document.documentElement.clientWidth };
    const r = el.getBoundingClientRect();
    const shift = r.left < region.left + 12 ? region.left + 12 - r.left : r.right > region.right - 12 ? region.right - 12 - r.right : 0;
    el.style.marginLeft = `${shift}px`;
    el.style.setProperty("--caret", `calc(50% - ${shift}px)`);
    if (r.top < region.top + 12) el.dataset.below = "";
    if (typeof el.animate === "function") {
      el.animate(motionReduced() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "scale(.96)" }, { opacity: 1, transform: "scale(1)" }], {
        duration: MENU_IN_MS, easing: "cubic-bezier(.2,.8,.2,1)",
      });
    }
    const items = [...el.querySelectorAll<HTMLElement>("[role^=menuitem]")];
    (items.find((b) => b.dataset.emote === throws.lastEmote) ?? items[0])?.focus({ preventScroll: true });
    // Focus once, on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const out = (e: PointerEvent) => {
      if (!(e.target instanceof Node && (ref.current?.contains(e.target) || button.current?.contains(e.target)))) close(false);
    };
    document.addEventListener("pointerdown", out, true);
    return () => document.removeEventListener("pointerdown", out, true);
  }, [button, close]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
      return;
    }
    if (e.key === "Tab") return close(false);
    const items = [...(ref.current?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    const step = ({ ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 } as Record<string, number>)[e.key];
    if (e.key === "Home" || e.key === "End" || step) {
      e.preventDefault();
      items[e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : (i + step + items.length) % items.length]?.focus();
    }
  };

  const fire = async (emote: SeatEmote) => {
    const problem = await throws.send(userId, emote);
    if (problem) setSay(problem);
    else close(true);
  };

  return (
    <div ref={ref} data-seat-menu="">
      {/* A status cannot sit inside role="menu": it is the menu's sibling, in the same float. */}
      <div data-seat-menu-say="" role="status" hidden={!blocked && !say}>
        {roomOff ? "Throws are off in this room." : blocked ? `${first} isn't taking throws.` : say}
      </div>
      <div role="menu" aria-label={label} onKeyDown={onKeyDown} data-seat-menu-items="">
      {!blocked && (
        <div data-seat-menu-row="" role="group" aria-label={me ? "React" : `Throw at ${first}`}>
          {SEAT_EMOTES.map((e) => (
            <button key={e} type="button" role="menuitem" data-emote={e} aria-label={me ? EMOTE_LABELS[e] : `${EMOTE_LABELS[e]} at ${first}`} title={EMOTE_LABELS[e]} onClick={() => void fire(e)}>
              <TableIcon name={e} />
            </button>
          ))}
        </div>
      )}
      {me && throws.canSwitch && (
        <button type="button" role="menuitemcheckbox" aria-checked={throws.throwsOn} data-seat-menu-item="" onClick={() => { throws.setThrowsOn(!throws.throwsOn); close(true); }}>
          <TableIcon name="smile" />
          <span>Allow throws in this room</span>
          <span data-seat-menu-tick="">{throws.throwsOn ? "On" : "Off"}</span>
        </button>
      )}
      {me && throws.setAnnounceOthers && (
        <button type="button" role="menuitemcheckbox" aria-checked={throws.announceOthers} data-seat-menu-item="" onClick={() => { throws.setAnnounceOthers?.(!throws.announceOthers); close(true); }}>
          <TableIcon name="smile" />
          <span>Announce others' throws</span>
          <span data-seat-menu-tick="">{throws.announceOthers ? "On" : "Off"}</span>
        </button>
      )}
      {me ? (
        <button type="button" role="menuitemcheckbox" aria-checked={throws.optedOut} data-seat-menu-item="" onClick={() => { throws.setOptedOut(!throws.optedOut); close(true); }}>
          <TableIcon name="no-throws" />
          <span>Don't allow throws at me</span>
          <span data-seat-menu-tick="">{throws.optedOut ? "On" : "Off"}</span>
        </button>
      ) : (
        <button type="button" role="menuitem" data-seat-menu-item="" onClick={() => { throws.toggleMute(userId); close(true); }}>
          <TableIcon name="mute" />
          <span>{throws.muted.has(userId) ? `Unmute ${first}'s throws` : `Mute ${first}'s throws`}</span>
        </button>
      )}
      </div>
    </div>
  );
}
