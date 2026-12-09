import { spacePath } from "./paths";

/**
 * The whole invite, as one link.
 *
 * The passcode rides in the fragment, so one click seats them with nothing to
 * read off a second line and retype. A fragment never reaches the server or a
 * Referer header, so it stays out of access logs — see takeInviteCode in
 * SpacePage for the other end of that trip. An open space has no code, so the
 * link is the whole invite already.
 */
export function inviteLink(org: string, slug: string, passcode: string): string {
  const link = `${window.location.origin}${spacePath(org, slug)}`;
  return passcode ? `${link}#c=${encodeURIComponent(passcode)}` : link;
}

/** Where an invite handle waits for the space page; see takeParkedInvite in SpacePage. */
export const pendingInviteKey = "parley:pending-invite";

/** Parks a minted handle for the space page to spend on its next mount. */
export function parkInviteHandle(org: string, slug: string, handle: string): void {
  try {
    sessionStorage.setItem(pendingInviteKey, JSON.stringify({ handle, org, slug, at: Date.now() }));
  } catch {
    // Storage off: the space page asks for the code instead.
  }
}
