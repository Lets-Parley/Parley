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
import { keepPendingSettings, keepVersionsFor, listenForNotificationChanges } from "../lib/notificationSettings";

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
  // A read that finds nobody drops every version, but only once its null is written: a superseded read never is.
  useEffect(() => qc.getQueryCache().subscribe((e) => {
    if (e.type === "updated" && e.action.type === "success" && !e.action.manual && e.query.queryKey[0] === "me" && e.query.state.data === null) keepVersionsFor(undefined);
  }), [qc]);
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
export function NameGate({
  beforePublish,
  onDone,
  onCancel,
  because,
}: {
  beforePublish?: () => Promise<void>;
  onDone?: (me: Me) => void;
  // Without a way out, Escape closes the dialog and leaves the caller believing
  // the gate is still up: the button that opened it goes dead and only a reload
  // recovers. A caller that can be returned to passes this, and Escape and the
  // ✕ then mean the same thing.
  onCancel?: () => void;
  // What the visitor was in the middle of. The gate interrupts something, and
  // saying what makes it read as a step rather than an ambush.
  because?: string;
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
  const fieldId = useId();
  const errorId = useId();

  if (mode.data?.mode === "oidc") return <SigninGate onCancel={onCancel} because={because} />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    try {
      const me = await api<Me>("POST", "/api/me", { name });
      if (beforePublish) await beforePublish();
      rememberOpenSession(me.name);
      qc.setQueryData(["me"], me);
      onDone?.(me);
    } catch (err) {
      setError(errorText(err));
    }
  }

  const title = lapsed ? "Your seat expired" : "What should we call you?";
  const submitLabel = lapsed ? "Take a seat as a new guest" : "Take a seat";

  return (
    <div data-world="tabletop" className="contents">
    <Modal title={title} onClose={onCancel} opaque>
      <form onSubmit={submit} className="flex flex-col gap-3">
        {because && <p className="text-sm font-bold text-ink text-pretty">{because}</p>}
        <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
          {lapsed ? (
            <>
              This browser no longer has your seat, usually because its cookie
              was cleared or expired. Continuing makes a{" "}
              <strong className="font-bold text-ink">new guest</strong> identity
              on this device; your previous name and memberships stay with the
              old one.
            </>
          ) : (
            <>
              It is the name your team sees at the table. Nothing leaves this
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
          <p id={errorId} role="alert" className="tt-alert">
            {error}
          </p>
        )}
        <button type="submit" className={buttonLead} disabled={!name.trim()}>
          {submitLabel}
        </button>
        {lapsed && (
          <button
            type="button"
            className="tt-link touch-hit self-center"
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
function SigninGate({ onCancel, because }: { onCancel?: () => void; because?: string }) {
  const next = window.location.pathname + window.location.search;
  return (
    <div data-world="tabletop" className="contents">
    <Modal title="Sign in to take a seat" onClose={onCancel} opaque>
      <div className="flex flex-col gap-3">
        {because && <p className="text-sm font-bold text-ink text-pretty">{because}</p>}
        <p className="text-sm text-(color:--tt-ink-soft) text-pretty">
          This Parley signs you in through your
          organization. You'll come straight back here, and what you have typed
          is held while you go.
        </p>
        <a
          href={`/auth/login?next=${encodeURIComponent(next)}`}
          data-autofocus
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
