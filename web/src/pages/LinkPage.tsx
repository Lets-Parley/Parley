import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, errorText, type Me } from "../lib/api";
import {
  clearLinkToken,
  readLinkToken,
  rememberLinkGuest,
  type Redemption,
} from "../lib/links";
import { buttonPrimary, inputClass } from "../components/Modal";
import { Felt } from "../components/Felt";
import { Logo, ThemeToggle } from "../components/Brand";
import { DeadEnd } from "../components/DeadEnd";
import { AvatarPicker } from "../components/AvatarPicker";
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
  const [icon, setIcon] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();
  const headingId = useId();

  useEffect(clearLinkToken, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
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
      <DeadEnd title="No seat at this table" why={`${DEAD_LINK} Check that you copied the whole link.`} />
    );
  }

  return (
    <div data-world="tabletop" data-join className="flex min-h-dvh flex-col">
      <header data-lp-top className="flex min-h-14 items-center gap-2 border-b border-line px-4">
        <span data-brand className="inline-flex items-center gap-2.5 font-display text-lg font-bold tracking-[-0.02em]">
          <Logo size={26} />
          Parley
        </span>
        <span className="flex-1" />
        <ThemeToggle />
      </header>
      <main className="flex justify-center px-3 py-6 sm:px-4 sm:py-16">
        {/* A page, not a dialog: the token is gone from the URL, so there is
            nothing to dismiss back to. */}
        <section data-joincard aria-labelledby={headingId} className="w-full max-w-[460px] overflow-hidden rounded-card border border-line bg-surface">
          <Felt variant="flat" data-jc-felt className="flex flex-col gap-2 px-5 pb-20 pt-6 sm:px-6">
            <h1 id={headingId} className="font-display text-2xl font-bold sm:text-[28px]">
              Take a seat
            </h1>
            <p data-jc-line className="text-sm">A guest link to one room. No account, no email.</p>
          </Felt>
          <form onSubmit={submit} className="flex flex-col gap-4 px-5 pb-5 sm:px-6 sm:pb-6">
            {/* Avatar first: the face is what the table sees. The real hue is
                assigned on redeem; the preview borrows a mid-arc one. */}
            <div data-jc-picker className="relative z-[1] -mt-16">
              <AvatarPicker layout="carousel" name={name.trim() || "?"} hue={180} value={icon} onChange={setIcon} />
            </div>
            <div>
              <label htmlFor={fieldId} className="mb-2 block text-sm font-bold text-ink">
                Your name
              </label>
              <input
                id={fieldId}
                className={inputClass}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                maxLength={64}
                autoComplete="nickname"
                aria-describedby={error ? errorId : undefined}
                autoFocus
              />
            </div>
            {error && (
              <p id={errorId} role="alert" className="text-sm font-bold text-stop">
                {error}
              </p>
            )}
            <button type="submit" className={buttonPrimary + " w-full"} disabled={busy || !name.trim()}>
              {busy ? "Joining…" : "Take a seat"}
            </button>
            <p data-jc-foot className="text-center text-[13px] text-ink-soft text-balance">
              This room only, until the link expires or you leave.
            </p>
          </form>
        </section>
      </main>
    </div>
  );
}
