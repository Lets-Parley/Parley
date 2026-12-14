import { ApiError } from "./api";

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
