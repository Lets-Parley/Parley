import { orgInvitePath, spacePath } from "./paths";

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
export function parkInviteHandle(org: string, slug: string, handle: string): boolean {
  try {
    sessionStorage.setItem(pendingInviteKey, JSON.stringify({ handle, org, slug, at: Date.now() }));
    return true;
  } catch {
    return false;
  }
}

export function dropParkedInvite(org: string, slug: string, handle?: string): void {
  try {
    const parked = JSON.parse(sessionStorage.getItem(pendingInviteKey) ?? "null");
    if (parked?.org !== org || parked.slug !== slug || (handle && parked.handle !== handle)) return;
    sessionStorage.removeItem(pendingInviteKey);
  } catch {
    // Nothing was parked.
  }
}

/** An org's own invite (#1397). Its token rides in the fragment, like the join code above. */
export function orgInviteLink(token: string): string {
  return `${window.location.origin}${orgInvitePath}#t=${encodeURIComponent(token)}`;
}

/**
 * Where an org invite's token waits out a sign-in round trip: this tab only,
 * dropped when the page comes back, and ignored once the server would have
 * dropped the sign-in too (flowCookieTTL in internal/api/auth.go). There is no
 * short-lived handle to park instead, as a space invite has.
 */
const pendingOrgInviteKey = "parley:pending-org-invite";
const pendingOrgInviteMaxAgeMs = 10 * 60 * 1000;

export function parkOrgInvite(token: string): void {
  try {
    sessionStorage.setItem(pendingOrgInviteKey, JSON.stringify({ token, at: Date.now() }));
  } catch {
    // Storage off: they open the link again once signed in.
  }
}

export function dropParkedOrgInvite(): void {
  try {
    sessionStorage.removeItem(pendingOrgInviteKey);
  } catch {
    // Nothing was parked.
  }
}

/** The parked token, or "". Pure, so React may call it twice. */
export function parkedOrgInvite(): string {
  try {
    const parked = JSON.parse(sessionStorage.getItem(pendingOrgInviteKey) ?? "null") as { token?: unknown; at?: unknown } | null;
    if (typeof parked?.token !== "string" || typeof parked.at !== "number") return "";
    return Date.now() - parked.at <= pendingOrgInviteMaxAgeMs ? parked.token : "";
  } catch {
    return "";
  }
}
