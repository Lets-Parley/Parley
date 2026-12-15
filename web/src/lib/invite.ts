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

/**
 * A room's invite: the space invite plus the room, so the person lands in the
 * room once they are in. The room id rides in the query string, which survives
 * the sign-in round trip; the code stays in the fragment.
 */
export function roomInviteLink(org: string, slug: string, passcode: string, roomId: string): string {
  const link = `${window.location.origin}${spacePath(org, slug)}?room=${encodeURIComponent(roomId)}`;
  return passcode ? `${link}#c=${encodeURIComponent(passcode)}` : link;
}

/** The room an invite named, if it is a well-formed id. The room's own
 *  membership check still decides whether it opens. */
export function invitedRoom(search: string): string | undefined {
  const id = new URLSearchParams(search).get("room") ?? "";
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : undefined;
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
