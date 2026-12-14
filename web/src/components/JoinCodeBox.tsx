import { useId, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../lib/api";
import { spacePath } from "../lib/paths";
import { parkInviteHandle } from "../lib/invite";
import { CodeInput } from "./CodeInput";

type Lookup = { org: string; space: string; handle: string };

/** One answer for every miss: the server's lookup is no oracle, and neither is this. */
export const JOIN_CODE_MISS = "No space has that join code. Check it, or paste the invite link.";
/** The lookup has its own hourly budget; a 429 says nothing about the code. */
export const JOIN_CODE_LIMITED = "Too many tries from here. Wait an hour, then try again.";
/** Anything else is the server or the network, not the code. */
export const JOIN_CODE_FAILED = "Couldn’t check that code just now. Try again in a moment.";

/**
 * Every refusal at a space's join door, in this app's words. The server's
 * text is never shown: its words predate the join-code name. A refused
 * handle (from a code found on Home, which lives five minutes and spends once)
 * means the code has to be entered again.
 */
export function joinRefusal(err: unknown, handle = false): string {
  const status = err instanceof ApiError ? err.status : 0;
  if (status === 403 || (handle && status === 404))
    return handle
      ? "That join code needs entering again. Type it in the boxes."
      : "That join code doesn’t match this space. Check for a typo, or ask whoever invited you.";
  if (status === 429) return "Too many tries. Wait a minute, then enter the join code again.";
  return "Couldn’t join just now. Try again in a moment.";
}

/** The shape store.slugify produces: lowercase letters and digits, single dashes between. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function lookupError(err: unknown): string {
  if (err instanceof ApiError && err.status === 404) return JOIN_CODE_MISS;
  if (err instanceof ApiError && err.status === 429) return JOIN_CODE_LIMITED;
  return JOIN_CODE_FAILED;
}

/**
 * "Have a join code?": the code alone finds its space. The lookup mints the
 * same short-lived invite handle an invite link does; it is parked for the
 * space page, which spends it at the join door, so the code itself never
 * reaches the URL or storage.
 */
export function JoinCodeBox({ as: H = "h2", bare = false }: { as?: "h2" | "h3"; bare?: boolean } = {}) {
  const navigate = useNavigate();
  const [error, setError] = useState<string>();
  const [found, setFound] = useState(false);
  const [busy, setBusy] = useState(false);
  const headingId = useId();

  async function lookup(code: string) {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api<Lookup>("POST", "/api/join-codes/lookup", { code });
      // Anything else is not an address this app makes: say the check failed
      // rather than park a handle for it or navigate somewhere odd.
      if (typeof r?.org !== "string" || typeof r.space !== "string" || !SLUG.test(r.org) || !SLUG.test(r.space)) {
        throw new Error("malformed lookup");
      }
      setFound(true);
      // The address is built here from org and slug (lib/paths), never taken
      // whole from the response, and the handle is parked for that same space.
      parkInviteHandle(r.org, r.space, r.handle);
      void navigate(spacePath(r.org, r.space));
    } catch (err) {
      setError(lookupError(err));
      setBusy(false);
    }
  }

  return (
    <section data-join-code-box data-bare={bare ? "" : undefined} aria-labelledby={headingId} className={bare ? "w-full text-left" : "w-full max-w-sm rounded-(--tt-r-card) border border-(color:--tt-line) bg-(--tt-surface) p-5 text-left"}>
      {/* Bare, it sits in its caller's card and takes that card's heading style. */}
      <H id={headingId} className={H === "h3" ? "mb-3" : "mb-3 font-display text-lg font-bold"}>
        Have a join code?
      </H>
      <CodeInput labelledBy={headingId} onComplete={(code) => void lookup(code)} error={error} found={found} disabled={busy} />
      {!error && <p className="mt-2 text-[13px] text-(color:--tt-ink-soft)">Or paste the invite link into the boxes.</p>}
    </section>
  );
}
