import { useEffect, useId, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, errorText, type Me } from "../lib/api";
import {
  clearSessionMemory,
  noteSessionEnded,
  openSessionLapsed,
  rememberOpenSession,
} from "../lib/sessionMemory";
import { Modal, buttonLead, inputClass, labelClass } from "./Modal";
import { FaceStrip } from "./FacePicker";
import { presets } from "../lib/face";
import { useToast } from "../lib/ui";
import { keepPendingSettings, listenForNotificationChanges } from "../lib/notificationSettings";

/**
 * Which sign-in flow this server uses. Asked once and cached: it is fixed at
 * boot, so re-fetching it would only add a round trip to every gate.
 */
export function useAuthMode() {
  return useQuery({
    queryKey: ["auth-mode"],
    queryFn: () => api<{ mode: "open" | "oidc" }>("GET", "/api/auth"),
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * Who the server says you are, or null when nobody. `enabled` is how a caller
 * that already holds a link-bound identity keeps this from asking a route it
 * knows it is refused.
 */
/** `/api/me` answers, merged at cache-write time; a setQueryData write is not one. */
const answers = new WeakSet<Me>();

export function useMe(enabled = true) {
  const qc = useQueryClient();
  const query = useQuery({
    enabled,
    queryKey: ["me"],
    queryFn: async () => {
      try {
        const me = await api<Me>("GET", "/api/me");
        // Link guests are a one-room capability, not an open-mode seat to
        // recover into — remembering them would show the expired-session
        // gate after Leave room or link expiry.
        if (!me.linkSessionId) rememberOpenSession(me.name);
        answers.add(me);
        return me;
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) {
          if (e.message === "session ended") noteSessionEnded();
          return null;
        }
        throw e;
      }
    },
    // Merged as the cache is written, not when the read returns: a save can end in between.
    structuralSharing: (_old: unknown, fresh: unknown) =>
      fresh && answers.has(fresh as Me) ? keepPendingSettings(fresh as Me) : fresh,
    staleTime: Infinity,
    retry: false,
  });
  useEffect(() => {
    if (!enabled) return;
    const refresh = () =>
      void qc.refetchQueries({ queryKey: ["me"], exact: true, type: "active" });
    window.addEventListener("focus", refresh);
    const stopListening = listenForNotificationChanges(refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      stopListening();
    };
  }, [enabled, qc]);
  return query;
}

// Asks for a display name the first time one is needed, then gets out of the
// way. On a server with an identity provider there is nothing to ask: the same
// gate sends people to sign in instead, so callers need no mode of their own.
//
// When this browser already held an open-mode seat and the cookie no longer
// resolves, the copy changes: continuing mints a *new* anonymous identity,
// and the previous memberships stay with the orphaned one. Pretending that is
// a first visit is how someone ends up a stranger at their own space.
/** Said when the seat stands but the face did not save. */
export const FACE_NOT_SAVED = "Your face did not save. You are seated with your initials.";

export function NameGate({
  beforePublish,
  onDone,
  onCancel,
  because,
  opaque = true,
  signIn,
  spaceName,
}: {
  beforePublish?: () => Promise<void>;
  onDone?: (me: Me, faceSaved: boolean) => void;
  // Without a way out, Escape closes the dialog and leaves the caller believing
  // the gate is still up: the button that opened it goes dead and only a reload
  // recovers. A caller that can be returned to passes this, and Escape and the
  // ✕ then mean the same thing.
  onCancel?: () => void;
  // What the visitor was in the middle of. The gate interrupts something, and
  // saying what makes it read as a step rather than an ambush.
  because?: string;
  // The solid cover hides what sits behind the gate. A caller with nothing
  // secret behind it (a space's own door) passes false.
  opaque?: boolean;
  spaceName?: string;
  signIn?: { title: string; body: string };
}) {
  const qc = useQueryClient();
  const mode = useAuthMode();
  const remembered = openSessionLapsed();
  // "Not you?" forgets the remembered seat, and with it the prefilled name,
  // which on a shared machine may be somebody else's.
  const [fresh, setFresh] = useState(false);
  const lapsed = remembered.lapsed && !fresh;
  const [name, setName] = useState(lapsed ? remembered.lastName : "");
  const [error, setError] = useState("");
  // The same preset the signed-link door starts from: a face, not a blank disc.
  const [icon, setIcon] = useState(presets[9].id);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const fieldId = useId();
  const errorId = useId();

  if (mode.data?.mode === "oidc") return <SigninGate onCancel={onCancel} because={because} {...signIn} />;

  async function submit() {
    if (busy || !name.trim()) return;
    setBusy(true);
    try {
      let me = await api<Me>("POST", "/api/me", { name });
      // The seat is taken first; a face that fails to save leaves initials,
      // changeable later from the profile. The join body never carries it.
      let faceSaved = true;
      if (icon) {
        me = await api<Me>("PATCH", "/api/me/avatar", { icon }).catch(() => {
          faceSaved = false;
          toast(FACE_NOT_SAVED);
          return me;
        });
      }
      if (beforePublish) await beforePublish();
      rememberOpenSession(me.name);
      qc.setQueryData(["me"], keepPendingSettings(me));
      onDone?.(me, faceSaved);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const title = lapsed ? "Your seat expired" : spaceName ? `You’re invited to ${spaceName}` : "What should we call you?";
  const submitLabel = lapsed ? "Take a seat as a new guest" : spaceName ? "Join space" : "Take a seat";

  return (
    <div data-world="tabletop" className="contents">
    <Modal title={title} onClose={busy ? undefined : onCancel} opaque={opaque}>
      <form onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit();
      }} className="flex flex-col gap-3">
        {because && <p className="text-sm font-bold text-(color:--tt-ink) text-pretty">{because}</p>}
        <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
          {lapsed ? (
            <>
              This browser no longer has your seat, usually because its cookie
              was cleared or expired. Continuing makes a{" "}
              <strong className="font-bold text-(color:--tt-ink)">new guest</strong> identity
              on this device; your previous name and memberships stay with the
              old one.
            </>
          ) : (
            <>
              Your team will see this name at the table. Nothing leaves this
              server — no account, no email, just a cookie in this browser.
            </>
          )}
        </p>
        <div>
          <label htmlFor={fieldId} className={labelClass + " mt-0"}>
            Your name
          </label>
          <input
            id={fieldId}
            className={inputClass}
            disabled={busy}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Your name"
            maxLength={64}
            aria-describedby={error ? errorId : undefined}
            autoFocus
            data-autofocus
          />
        </div>
        <fieldset disabled={busy} className="min-w-0"><FaceStrip name={name.trim() || "You"} value={icon} onChange={setIcon} /></fieldset>
        {error && (
          <p id={errorId} role="alert" className="tt-alert">
            {error}
          </p>
        )}
        <button type="submit" data-lead="" className="tt-btn tt-btn-signal touch-hit h-auto! min-h-11 py-2! whitespace-normal wrap-anywhere" disabled={busy || !name.trim()}>
          {busy ? <span role="status">Saving your name…</span> : submitLabel}
        </button>
        {lapsed && (
          <button
            type="button"
            className="tt-link touch-hit self-center"
            disabled={busy}
            onClick={() => {
              clearSessionMemory();
              setName("");
              setFresh(true);
            }}
          >
            Not you? Start fresh
          </button>
        )}
      </form>
    </Modal>
    </div>
  );
}

// A full page navigation, not fetch: the identity provider needs to own the
// browser for a moment, and it may want to show its own login screen.
function SigninGate({
  onCancel,
  because,
  title = "Sign in to take a seat",
  body = "This Parley signs you in through your organization. You'll come straight back here, and what you have typed is held while you go.",
}: {
  onCancel?: () => void;
  because?: string;
  title?: string;
  body?: string;
}) {
  const next = window.location.pathname + window.location.search;
  return (
    <div data-world="tabletop" className="contents">
    <Modal title={title} onClose={onCancel} opaque>
      <div className="flex flex-col gap-3">
        {because && <p className="text-sm font-bold text-(color:--tt-ink) text-pretty">{because}</p>}
        <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
          {body}
        </p>
        <a
          href={`/auth/login?next=${encodeURIComponent(next)}`}
          data-autofocus
          data-lead=""
          className={buttonLead + " text-center"}
        >
          Continue to sign in
        </a>
      </div>
    </Modal>
    </div>
  );
}

/** Drop the remembered seat. Call on intentional sign-out so the next visit
 *  is a first visit, not an "expired session" warning. */
export { clearSessionMemory };
