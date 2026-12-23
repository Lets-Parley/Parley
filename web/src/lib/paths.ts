/**
 * Every URL that names a space, in one place.
 *
 * A slug is unique inside an org rather than across the instance, so it is no
 * longer an address on its own: both halves have to travel together. These
 * exist so that stays true by construction — eight template literals scattered
 * across pages would drift the moment one of them was missed, and the one that
 * was missed would 404.
 */

/**
 * The SPA route for a space. A slug read from the route arrives decoded, so
 * both halves are encoded to stay one segment each.
 */
export function spacePath(org: string, slug: string): string {
  return `/o/${encodeURIComponent(org)}/s/${encodeURIComponent(slug)}`;
}

/** The SPA route for a space's settings. */
export function spaceSettingsPath(org: string, slug: string): string {
  return `${spacePath(org, slug)}/settings`;
}

/** The API base for one space. Sub-resources append to it. */
export function spaceApi(org: string, slug: string): string {
  return `/api/orgs/${encodeURIComponent(org)}/spaces/${encodeURIComponent(slug)}`;
}

/** The API for a space's saved decks. One deck appends its id. */
export function decksApi(org: string, slug: string): string {
  return `${spaceApi(org, slug)}/decks`;
}

/** The SPA route for an org's directory of spaces. */
export function orgPath(org: string): string {
  return `/o/${org}`;
}

/** The landing page with its create form open, aimed at one org. */
export function createSpacePath(org: string): string {
  return `/?create=${encodeURIComponent(org)}`;
}

/**
 * The API for the spaces in one org the caller may see.
 *
 * The answer is one page. `after` is the opaque cursor the previous page
 * returned as `next`, and it is passed straight back rather than interpreted —
 * a client that reads it is a client that will break when the server's paging
 * key changes.
 */
export function orgSpacesApi(org: string, after = ""): string {
  const base = `/api/orgs/${org}/spaces`;
  return after ? `${base}?after=${encodeURIComponent(after)}` : base;
}

/** The API for a space's kudos. Withdrawing one appends its id. */
export function kudosApi(org: string, slug: string): string {
  return `${spaceApi(org, slug)}/kudos`;
}

/** The recipient's one answer to a kudo: PUT gives it, DELETE withdraws it. */
export function kudoAnswerApi(org: string, slug: string, id: string): string {
  return `${kudosApi(org, slug)}/${id}/answer`;
}

/** The recipient putting a kudo with the others: marks it read. */
export function kudoSeenApi(org: string, slug: string, id: string): string {
  return `${kudosApi(org, slug)}/${id}/seen`;
}

/** The org admin hub. `tab` is "spaces", "members" or "audit"; omitted, it opens on spaces. */
export function adminPath(org: string, tab?: "spaces" | "members" | "audit"): string {
  return tab ? `/o/${org}/admin/${tab}` : `/o/${org}/admin`;
}

/** The custody API: read-only use of `/spaces` and `/members` from the hub. */
export function adminApi(org: string): string {
  return `/api/orgs/${org}/admin`;
}

/** The SPA route for the operator's plugin administration surface. */
export function pluginsPath(org: string): string {
  return `/o/${org}/admin/plugins`;
}

/** The API for plugin administration in one org. Sub-resources append to it. */
export function pluginsApi(org: string): string {
  return `/api/orgs/${org}/admin/plugins`;
}

/** Installed plugin UI chrome for one org — nav slots, members only. */
export function orgPluginPanelsApi(org: string): string {
  return `/api/orgs/${org}/plugins/panels`;
}

/** The space's standup schedule. Members read it; only an owner may PUT it. */
export function standupScheduleApi(org: string, slug: string): string {
  return `${spaceApi(org, slug)}/standup-schedule`;
}

/** The space's weekly team participation trend. Members only; no parameters. */
export function standupTrendApi(org: string, slug: string): string {
  return `${spaceApi(org, slug)}/standup-trend`;
}

/** The caller's own away days. Removing one appends its id. */
export function awayApi(id = ""): string {
  return id ? `/api/me/away/${encodeURIComponent(id)}` : "/api/me/away";
}

/** POST creates an org (instance operator only); GET lists the caller's orgs. */
export const orgsApi = "/api/orgs";

/** Where an org's invite link opens. The token is in the fragment and names the org, so the path does not. */
export const orgInvitePath = "/invite";

/** Preview or accept an org invite; the token goes in the body. */
export const orgInvitesApi = "/api/org-invites/redeem";

/** The SPA route for the instance plugin catalog. It belongs to no org. */
export const catalogPath = "/catalog";

/** The catalog API: GET lists it; uploads POST to `${catalogApi}/bundles`. */
export const catalogApi = "/api/catalog";
