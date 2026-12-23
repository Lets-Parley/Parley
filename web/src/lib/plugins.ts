/**
 * The shapes the plugin administration surface reads.
 *
 * There is deliberately no capability copy in this file. Every human-readable
 * sentence about what a grant permits — and every expanded wildcard — is
 * written by the server in `internal/plugin`, beside the guard that enforces
 * it, so the screen cannot promise a rule the host does not apply.
 */

/** One capability, as the server describes it to a person. */
export type DescribedGrant = {
  capability: string;
  scope: string;
  /** The consequence sentence. Never assembled on this side. */
  permits: string;
  limits?: string;
  /** Worked examples of what an allowlist entry covers, and what it does not. */
  allows?: string[];
  refuses?: string[];
};

export type PluginHealth = {
  state: "healthy" | "degraded" | "disabled" | "unknown";
  reason: string;
  lastError?: string;
  recoversAt?: string;
};

/** An upgrade waiting on an operator, as a diff against the grants in force. */
export type PendingUpgrade = {
  revision: string;
  bundle?: BundleRef;
  version: string;
  grants: DescribedGrant[];
  added: DescribedGrant[];
  removed: DescribedGrant[];
};

export type InstalledPlugin = {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  grants: DescribedGrant[];
  /** Session kinds this plugin provides; they are what blocks an uninstall. */
  provides: string[];
  pending?: PendingUpgrade;
  health: PluginHealth;
  /** The catalog bundle it is pinned to; null means it is not in the catalog. */
  bundle?: BundleRef | null;
  inCatalog?: boolean;
  /** Every bundle it has run, newest first: the only rollback targets. */
  history?: (BundleRef & { version: string })[];
};

/** A stored bundle an install names, by the digest and key id the catalog lists. */
export type BundleRef = { digest: string; key_id: string };

export function trustWarning(from: BundleRef | null | undefined, to: BundleRef | undefined): string {
  return from?.key_id && to?.key_id === ""
    ? "This will replace a signed bundle with an unsigned bundle. Parley cannot verify its publisher."
    : "";
}

export type CatalogVersion = BundleRef & {
  version: string;
  grants: DescribedGrant[];
  settings?: unknown;
  /** Display names of the session kinds it declares. */
  provides?: string[];
  published_at?: string;
};

/** GET /api/catalog. */
export type Catalog = {
  can_upload: boolean;
  plugins: { name: string; versions: CatalogVersion[] }[];
};

export type PluginRegistry = {
  hostRunning: boolean;
  secretsAvailable: boolean;
  installs: InstalledPlugin[];
};

/** One session kind a package declares, as preview and install both carry it. */
export type PluginKindDef = {
  icon_png?: string;
  kind: string;
  display: string;
};

/** What the server says an uploaded package would be permitted, before anything is installed. */
export type PluginPreview = {
  name: string;
  version: string;
  grants: DescribedGrant[];
  upgrade: boolean;
  current?: DescribedGrant[];
  added: DescribedGrant[];
  removed: DescribedGrant[];
  widens: boolean;
  kinds: PluginKindDef[];
  /** The stored bundle this preview describes; the install must name it back. */
  bundle?: BundleRef;
};

/**
 * The server declares these fields as arrays and, as of the fix in
 * internal/api/plugins.go, always marshals them as `[]` rather than `null`
 * for an install or a diff with nothing in it — a Go test pins that at the
 * wire. This is a second, independent line of defense on the read side: it
 * costs one `?? []` per field, and it means a stray `null` reaching the
 * browser (an older cached response, a future producer that forgets the
 * same discipline) degrades to "shows nothing" rather than white-screening
 * the page the way `install.provides.length` on a real `null` did.
 */
function orEmpty<T>(v: T[] | null | undefined): T[] {
  return v ?? [];
}

export function normalizePluginRegistry(reg: PluginRegistry): PluginRegistry {
  return {
    ...reg,
    installs: reg.installs.map((install) => ({
      ...install,
      grants: orEmpty(install.grants),
      provides: orEmpty(install.provides),
      history: orEmpty(install.history),
      pending: install.pending
        ? {
            ...install.pending,
            grants: orEmpty(install.pending.grants),
            added: orEmpty(install.pending.added),
            removed: orEmpty(install.pending.removed),
          }
        : install.pending,
    })),
  };
}

export function normalizePluginPreview(preview: PluginPreview): PluginPreview {
  return {
    ...preview,
    grants: orEmpty(preview.grants),
    current: preview.current ? orEmpty(preview.current) : preview.current,
    added: orEmpty(preview.added),
    removed: orEmpty(preview.removed),
    kinds: orEmpty(preview.kinds),
  };
}

/**
 * Which way moving to `target` goes from the version running now. The chooser
 * and the history both ask this, so they can never name one move two ways.
 */
export function direction(target: string, running?: string): "install" | "upgrade" | "rollback" | "same" {
  if (!running) return "install";
  const x = target.split(".").map(Number);
  const y = running.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i] ? "upgrade" : "rollback";
  return "same";
}

/** One setting a manifest declares: the flat JSON Schema subset the server accepts. */
export type SettingField = {
  type: "string" | "number" | "integer" | "boolean";
  title?: string;
  description?: string;
  default?: string | number | boolean;
  enum?: (string | number | boolean)[];
  pattern?: string;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: "secret";
};

/**
 * GET …/plugins/{id}/settings. A secret is never sent back: only whether it
 * is set, and whether a configured key can open it.
 */
export type PluginSettings = {
  revision: string;
  schema: { properties?: Record<string, SettingField>; required?: string[] } | null;
  values: Record<string, string | number | boolean>;
  secrets: Record<string, { set: boolean; undecryptable: boolean }>;
};

/**
 * What to say after a move: a 202 comes back with the upgrade pending, and
 * then it has not happened yet — it is waiting on what it would gain.
 */
export function outcome(view: InstalledPlugin | undefined, done: string): string {
  const added = view?.pending?.added ?? [];
  if (!view?.pending) return done;
  return `Waiting for approval: ${added.map((g) => (g.scope ? `${g.capability} ${g.scope}` : g.capability)).join(", ") || "the new version"}`;
}
