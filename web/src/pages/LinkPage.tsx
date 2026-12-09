import { useEffect, useId, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError, errorText, type Me } from "../lib/api";
import {
  clearLinkToken,
  readLinkToken,
  rememberLinkGuest,
  type Redemption,
} from "../lib/links";
import { Modal, buttonPrimary, inputClass, labelClass } from "../components/Modal";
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
    <Modal title="What should we call you?">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <p className="text-sm text-ink-soft text-pretty">
          You've been invited to one room by a guest link. It is the name your
          team sees at the table — no account or email. Your access lasts until
          the link expires or you choose Leave room. Closing this tab does not
          end your guest access.
        </p>
        {/* Avatar first: the face is what the table sees. The real hue is
            assigned on redeem; the preview borrows a mid-arc one. */}
        <AvatarPicker layout="carousel" name={name.trim() || "?"} hue={180} value={icon} onChange={setIcon} />
        <div>
          <label htmlFor={fieldId} className={labelClass + " mt-0"}>
            Your name
          </label>
          <input
            id={fieldId}
            className={inputClass}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            maxLength={64}
            aria-describedby={error ? errorId : undefined}
            autoFocus
            data-autofocus
          />
        </div>
        {error && (
          <p id={errorId} role="alert" className="text-sm font-bold text-stop">
            {error}
          </p>
        )}
        <button type="submit" className={buttonPrimary} disabled={busy || !name.trim()}>
          {busy ? "Joining…" : "Take a seat"}
        </button>
      </form>
    </Modal>
  );
}
