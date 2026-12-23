import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, errorText, type Me } from "../lib/api";
import {
  clearLinkToken,
  readLinkToken,
  rememberLinkGuest,
  type Redemption,
} from "../lib/links";
import { inputClass } from "../components/Modal";
import { Felt } from "../components/Felt";
import { Logo } from "../components/Brand";
import { TtThemeToggle } from "../components/TtThemeToggle";
import { DeadEnd } from "../components/DeadEnd";
import { Avatar } from "../components/Avatar";
import { FaceStrip } from "../components/FacePicker";
import { TtIcon } from "../components/TtIcon";
import { squash } from "../lib/motion";
import { useMotionPreference } from "../lib/motionPreference";
import { presets } from "../lib/face";
import { useToast } from "../lib/ui";

/**
 * Expired, revoked, exhausted and simply wrong are one 404 on the wire, and
 * this says one thing back. Telling a holder "expired" rather than "wrong"
 * would confirm the token was real, which is a probe worth answering with
 * nothing.
 */
const DEAD_LINK = "This link no longer works. Ask whoever shared it for a new one.";

/**
 * The door a signed link opens: a face and a name, then straight into the one room the
 * link is bound to. The token arrives in the fragment and is read exactly once.
 */
export function LinkPage() {
  const navigate = useNavigate();
  const toast = useToast();
  // Read pure, so React's double-invocation of an initializer cannot lose the
  // token; the wipe below is idempotent and lives in an effect instead.
  const [token] = useState(readLinkToken);
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  // A preset to start from: a guest sees a face, not a blank disc.
  const [icon, setIcon] = useState(presets[9].id);
  const [tried, setTried] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const { calm } = useMotionPreference();
  const helpId = useId();
  const triedId = useId();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const headingId = useId();

  useEffect(clearLinkToken, []);

  // Names the room before a redemption is spent on it. Any failure is silent:
  // the page works without a title, and only redeeming says a link is dead.
  useEffect(() => {
    if (!token) return;
    api<{ title: string }>("POST", "/api/links/preview", { token }).then(
      (r) => setTitle(r.title),
      () => {},
    );
  }, [token]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) {
      // aria-disabled, not disabled: the button stays focusable and says why.
      setTried(true);
      document.getElementById(fieldId)?.focus();
      return;
    }
    // One redemption spends one of the link's few. A second click while the
    // first is in flight would burn one for nothing.
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await api<Redemption>("POST", "/api/links/redeem", {
        token,
        name: name.trim(),
      });
      let me = r.me;
      // The seat is already taken; a portrait that fails to save leaves
      // initials, and the guest is told (a link guest has no profile to retry from).
      if (icon) {
        me = await api<Me>("PATCH", "/api/me/avatar", { icon }).catch(() => {
          toast("Your portrait did not save. You are seated with your initials.");
          return me;
        });
      }
      rememberLinkGuest({ sessionId: r.sessionId, me, expiresAt: r.expiresAt });
      navigate(`/session/${r.sessionId}`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? DEAD_LINK : errorText(err));
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <DeadEnd title="No seat in this room" why={`${DEAD_LINK} Check that you copied the whole link.`} />
    );
  }

  const shown = name.trim() || "You";
  const empty = !name.trim();
  const pick = (id: string) => {
    setIcon(id);
    if (stage.current) void squash(stage.current, { amount: 0.2, reduced: calm });
  };

  return (
    <div data-world="tabletop" data-join className="flex min-h-dvh flex-col">
      <header data-lp-top className="flex min-h-14 items-center gap-2 px-4">
        <span data-brand className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-[-0.02em]">
          <Logo size={26} />
          Parley
        </span>
        <span className="flex-1" />
        <TtThemeToggle />
      </header>
      <main data-jp-main="">
        {/* A page, not a dialog: the token is gone from the URL, so there is
            nothing to dismiss back to. */}
        <section data-joincard aria-labelledby={headingId}>
          <Felt variant="flat" data-jc-felt="">
            <h1 id={headingId}>Take a seat</h1>
            <p data-jc-seat="">
              <span data-yourseat="" aria-hidden>
                <Avatar name={shown} icon={icon} px={32} decorative />
              </span>
              <span className="[overflow-wrap:anywhere]">
                <span data-nm="" title={shown}>
                  {shown}
                </span>
                {`Your seat in ${title || "this room"}`}
              </span>
            </p>
          </Felt>
          <form onSubmit={(e) => void submit(e)} noValidate data-jc-body="">
            {/* Name first: the face is chosen around it. */}
            <div data-field="">
              <label htmlFor={fieldId}>Your name</label>
              <input
                id={fieldId}
                className={inputClass}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (e.target.value.trim()) setTried(false);
                }}
                placeholder="Your name"
                maxLength={64}
                autoComplete="nickname"
                aria-invalid={tried && empty ? true : undefined}
                aria-describedby={[helpId, error ? errorId : ""].filter(Boolean).join(" ")}
                autoFocus
              />
              <span id={helpId} data-jhelp="">
                {empty ? "Add your name to take a seat." : "Everyone in the room sees this name."}
              </span>
            </div>
            <FaceStrip name={shown} value={icon} onChange={pick} stageRef={stage} />
            {error && (
              <p id={errorId} role="alert" className="tt-alert">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="tt-btn tt-btn-signal" data-seat-btn=""
              disabled={busy}
              aria-disabled={empty ? true : undefined}
              aria-describedby={tried && empty ? triedId : undefined}
            >
              {busy ? "Joining…" : "Take a seat"}
              <TtIcon name="chev" />
            </button>
            {tried && empty && (
              <p id={triedId} data-jmsg="">
                <TtIcon name="alert" size={16} />
                Your seat needs a name. Type it above, then take a seat.
              </p>
            )}
            <p role="status" aria-live="polite" className="sr-only">
              {tried && empty ? "Your seat needs a name. Type it above, then take a seat." : ""}
            </p>
            <p data-jc-foot className="text-center text-[13px] text-(color:--tt-ink-soft) text-balance">
              This room only, until the link expires or you leave.
            </p>
          </form>
        </section>
      </main>
    </div>
  );
}
