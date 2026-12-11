import type { OrgMembership } from "./api";

/**
 * Whether to offer instance-operator controls: OIDC mode and admin of the
 * default org. A display hint only; the server decides every request.
 */
export function isInstanceOperator(orgs: OrgMembership[] | undefined, authMode: string | undefined): boolean {
  return authMode === "oidc" && !!orgs?.some((o) => o.slug === "default" && o.role === "admin");
}
