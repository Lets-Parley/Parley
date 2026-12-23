import { useDocumentTitle } from "../lib/ui";
import { useId, useRef, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, appWords, errorText } from "../lib/api";
import type {
  BundleRef,
  Catalog,
  InstalledPlugin,
  PluginRegistry,
  PluginSettings,
} from "../lib/plugins";
import { direction, normalizePluginRegistry, outcome, trustWarning } from "../lib/plugins";
import { adminPath, catalogApi, catalogPath, orgPath, pluginsApi } from "../lib/paths";
import { TtIcon } from "../components/TtIcon";
import { AdminFrame } from "../components/AdminFrame";
import { ConsentDialog } from "../components/ConsentDialog";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { AdminTabs } from "../components/AdminTabs";
import { GrantList } from "../components/GrantList";
import {
  Modal,
  buttonLead,
  buttonPrimary,
  buttonQuiet,
} from "../components/Modal";
import { useToast } from "../lib/ui";
import {
  contrastFailures,
  installThemePack,
  themeColorsBlocked,
  pairName,
  parseThemePack,
  uninstallThemePack,
  useInstalledThemePack,
  useThemeMode,
  VERSION_1,
  type ThemePack,
} from "../lib/theme";
import { currentScheme } from "../lib/pluginBridge";

/**
 * The operator's plugin surface — and the consent conversation.
 *
 * This is the only place a human sees what a plugin is asking for before it
 * gets it, so the wording here is part of the security boundary rather than
 * decoration. Two things follow, and both are load-bearing:
 *
 *   - **No capability copy is written in this file.** Every "can send…", every
 *     expanded wildcard, comes from the server's `preview` and list endpoints,
 *     which build it in `internal/plugin` next to the guards that enforce it.
 *     A screen that wrote its own sentences would drift from the rule the host
 *     applies, and the operator would be consenting to the wrong thing.
 *   - **Nothing here is authorization.** The routes 403 an ordinary member
 *     server-side; this page simply cannot be usefully reached without it.
 *
 * Two tiers, two visibly different acts. A theme pack is a value map: it is
 * parsed and applied in this browser, executes nothing, and needs no grant. A
 * plugin runs code in a sandbox, and cannot be installed at all without an
 * explicit grant decision — the checkbox below, and `grantsAccepted` on the
 * wire, which the server refuses to do without.
 */
export function PluginsPage() {
  const { org = "" } = useParams();
  useDocumentTitle(`Plugins - ${org} - Parley`);
  const qc = useQueryClient();
  const say = useToast();
  const base = pluginsApi(org);
  const title = useRef<HTMLHeadingElement>(null);

  const registry = useQuery({
    queryKey: ["plugins", org],
    queryFn: async () => normalizePluginRegistry(await api<PluginRegistry>("GET", base)),
    retry: false,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["plugins", org] });
  const refused = registry.error instanceof ApiError && registry.error.status === 403;

  const [query, setQuery] = useState("");
  // One plugin at a time, in the side panel the Spaces and Members tabs use.
  const [openId, setOpenId] = useState<string | null>(null);
  const installs = registry.data?.installs ?? [];
  const opened = installs.find((p) => p.id === openId);
  const q = query.trim().toLowerCase();
  const rows = installs.filter((p) => !q || p.name.toLowerCase().includes(q));

  return (
    <AdminFrame
      org={org}
      current="admin"
      crumbs={[
        { label: "Spaces", to: orgPath(org) },
        { label: "Admin", to: adminPath(org, "spaces") },
        { label: "Plugins" },
      ]}
    >
      <div data-admin-head="">
        <h1 ref={title} tabIndex={-1} className="focus-target">{refused ? "Plugins" : "Admin"}</h1>
      </div>
      {!refused && <AdminTabs org={org} />}

      {registry.data?.hostRunning === false && (
        <p className="tt-note">
          <TtIcon name="info" size={20} />
          <span>
            Plugins can't run on this server, so nothing here will run and no health shows.
          </span>
        </p>
      )}

      {refused && (
        <p role="status" className="tt-note">
          <span>
            You are not an administrator of {org}, so plugins are not available to you here. Ask an administrator of {org} to manage them, or{" "}
            <Link to={orgPath(org)} className="tt-link">go back to {org}</Link>.
          </span>
        </p>
      )}

      {/* The server is the enforcer, not this check — a refused GET still
          means every write would 403 too. A viewer the server has already
          refused does not see controls that only exist to fail. */}
      {!registry.isLoading && !refused && (
        <div className="tt-toolbar">
          <div className="tt-search">
            <TtIcon name="search" size={16} />
            <input className="tt-input touch-hit" type="search" placeholder="Find a plugin" aria-label="Find a plugin" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <span className="tt-sp" />
          {/* Nothing installed: the empty card's Browse catalog is the one way to the catalog (#1376). */}
          {!(registry.data && installs.length === 0) && (
            <Link to={catalogPath} className={buttonQuiet + " inline-flex items-center gap-1.5"}>
              <TtIcon name="catalog" size={16} />
              Browse catalog
            </Link>
          )}
          {/* Mounted either way, so a catalog ?install= link still opens; with nothing installed, its trigger is gone (A17). */}
          <InstallPanel org={org} installs={installs} onDone={refresh} onSay={say} trigger={!(registry.data && installs.length === 0)} />
        </div>
      )}

      {registry.isLoading && <p role="status" className="tt-sub">Loading installed plugins…</p>}
      {registry.error && !refused && (
        <div role="alert" className="tt-alert flex flex-wrap items-center gap-3">
          <p>{errorText(registry.error)}</p>
          <button type="button" className={buttonQuiet} disabled={registry.isFetching} onClick={() => void registry.refetch()}>
            {registry.isFetching ? "Trying again…" : "Try again"}
          </button>
        </div>
      )}
      {registry.data && rows.length === 0 && (
        <div className="tt-card" data-empty="">
          <div className="tt-empty">
            {q && installs.length > 0 ? (
              <>
                <h2>No plugins match</h2>
                <p>Nothing installed in {org} is named like “{query.trim()}”.</p>
                <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => setQuery("")}>
                  <TtIcon name="x" size={16} />
                  Clear search
                </button>
              </>
            ) : (
              <>
                <h2>Nothing is installed</h2>
                <p>Add a room kind or another plugin from the catalog.</p>
                <Link to={catalogPath} data-lead="" className={buttonLead + " inline-flex items-center gap-1.5"}>
                  <TtIcon name="catalog" size={16} />
                  Browse catalog
                </Link>
              </>
            )}
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <div className="tt-card tt-tcard">
          <div className="overflow-x-auto">
            <table className="tt-table">
              <caption className="sr-only">Plugins installed in this org</caption>
              <thead>
                <tr>
                  <th scope="col">Plugin</th>
                  <th scope="col" className="tt-hide-sm">Version</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="tt-act"><span className="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                    <tr key={p.id} aria-current={openId === p.id || undefined}>
                      <td>
                        <div className="tt-nm">{p.name}</div>
                        {p.provides.length > 0 && <div className="tt-sub">Provides {p.provides.join(", ")}</div>}
                        <div className="tt-badges tt-only-sm">
                          <span className="tt-badge">{p.version}</span>
                        </div>
                      </td>
                      <td className="tt-hide-sm tabular-nums">{p.version}</td>
                      <td>
                        {/* One status, as on the card: switched off is a plain Disabled, never a stop badge. */}
                        <PluginStatus enabled={p.enabled} health={p.health} />
                      </td>
                      <td className="tt-act">
                        <button
                          type="button"
                          data-row-open
                          className={buttonQuiet + " inline-flex items-center gap-1.5"}
                          aria-haspopup="dialog"
                          aria-label={`Manage ${p.name}`}
                          onClick={() => setOpenId(p.id)}
                        >
                          <TtIcon name="sliders" size={16} />
                          Manage
                        </button>
                      </td>
                    </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tt-foot-row">
            {rows.length === installs.length ? `${installs.length} installed` : `${rows.length} of ${installs.length} installed`}
          </div>
        </div>
      )}

      {opened && (
        <Modal title={opened.name} onClose={() => setOpenId(null)} anchor="side" width="24rem" passThrough>
          <InstalledCard install={opened} base={base} onDone={refresh} onSay={say} />
        </Modal>
      )}

      {/* The panel carries its own reset. A viewer the server refuses gets the
          reset alone: their browser may still hold a pack. */}
      {!registry.isLoading && (refused ? <ThemeReset org={org} onSay={say} onReset={() => title.current?.focus()} /> : <ThemePanel org={org} onSay={say} />)}
    </AdminFrame>
  );
}

/* ------------------------------------------------------------- the theme -- */

/**
 * The escape hatch, and why it is styled the way it is.
 *
 * A theme pack owns every color token in the app, including the ones a button
 * is drawn with. A reset control painted in `--tt-action` on
 * `--tt-surface` can be made invisible by the very pack it exists to undo,
 * so this one is drawn in literal hex with its own `colorScheme`. It never
 * reads a token, which is the whole of what makes it un-hideable: it sits in
 * the theme panel, beside the control that applied the pack, so the undo is
 * where the act was.
 */
const escapeHatch: React.CSSProperties = {
  background: "#ffffff",
  color: "#111111",
  border: "1px solid #111111",
  borderRadius: "8px",
  padding: "0.5rem 1.15rem",
  minHeight: "44px",
  fontWeight: 700,
  fontSize: "14px",
  colorScheme: "light",
  cursor: "pointer",
};

/** The one reset: shown while a pack is applied in this browser, in literal colors, words included. `onReset` places focus, since the button goes. */
function ThemeReset({ org, onSay, onReset }: { org: string; onSay: (m: string) => void; onReset: () => void }) {
  const textId = useId();
  const pack = useInstalledThemePack();
  const mode = useThemeMode();
  if (!pack) return null;
  return (
    <div style={{ ...escapeHatch, borderRadius: "12px", cursor: "auto", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.75rem", marginTop: "1rem" }} data-theme-reset="">
      <span id={textId} style={{ fontWeight: 400 }}>
        {pack.name} {pack.version} is saved in this browser.{themeColorsBlocked() && " The browser blocked the colors."}{!pack.modes[mode] && ` It has no ${mode} colors, so it is not showing now.`}
      </span>
      <button
        type="button"
        aria-describedby={textId}
        style={escapeHatch}
        onClick={() => {
          uninstallThemePack();
          api("DELETE", `${pluginsApi(org)}/themes`).catch(() => {});
          onSay("Back to the built-in colors in this browser.");
          onReset();
        }}
      >
        Reset
      </button>
    </div>
  );
}

/** How many problems or weak pairs are listed before the rest are counted. */
const LISTED = 6;

const NOT_A_PACK = "This file isn't a theme pack Parley can use.";

export function ThemePanel({ org, onSay }: { org: string; onSay: (m: string) => void }) {
  const fileId = useId();
  const ackId = useId();
  // Apply and Reset both leave the page once used; focus goes here, not to the body.
  const heading = useRef<HTMLHeadingElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [pack, setPack] = useState<ThemePack | null>(null);
  const [problem, setProblem] = useState<{ lead: string; list: string[] } | null>(null);
  const [ack, setAck] = useState(false);
  const failures = pack ? contrastFailures(pack) : [];

  function clear() {
    setAck(false);
    setPack(null);
    setProblem(null);
  }

  async function readFile(file: File) {
    clear();
    let parsed;
    try {
      parsed = parseThemePack(JSON.parse(await file.text()));
    } catch {
      if (picker.current?.files?.[0] !== file) return;
      setProblem({ lead: `${NOT_A_PACK} It is not valid JSON.`, list: [] });
      return;
    }
    if (picker.current?.files?.[0] !== file) return;
    if (parsed.ok) setPack(parsed.pack);
    else if (parsed.errors[0] === VERSION_1) setProblem({ lead: VERSION_1, list: [] });
    else setProblem({ lead: `${NOT_A_PACK} Ask its author to fix these:`, list: parsed.errors });
  }

  function apply() {
    if (!pack) return;
    try {
      installThemePack(pack, { acknowledgeContrast: ack });
    } catch (e) {
      onSay(errorText(e));
      return;
    }
    // The pack itself never leaves this browser — it is applied here. The
    // audit row is written anyway: "every install" has no exception for the
    // tier that executes nothing.
    api("POST", `${pluginsApi(org)}/themes`, {
      name: pack.name,
      version: pack.version,
      contrastAcknowledged: failures.length > 0,
    }).catch(() => {});
    const mode = currentScheme();
    onSay(
      themeColorsBlocked()
        ? `Saved ${pack.name}. The browser blocked the colors.`
        : pack.modes[mode]
        ? `Applied ${pack.name} in this browser.`
        : `Saved ${pack.name} in this browser. It has no ${mode} colors, so it shows only in ${mode === "dark" ? "light" : "dark"} mode.`,
    );
    if (picker.current) picker.current.value = "";
    clear();
    heading.current?.focus();
  }

  return (
    <section className="tt-card tt-pad mt-4">
      <h2 ref={heading} tabIndex={-1} className="tt-h2 focus-target">Theme packs</h2>
      <p className="tt-sub mt-1 max-w-prose text-pretty">
        A theme pack changes the app's colors and runs no code. It applies to
        this browser only, so nobody else sees it.
        You need a pack file to start: the{" "}
        <a className="tt-link" href="https://www.letsparley.io/features/themes/#theme-packs">theme packs guide</a>{" "}
        has one, Beacon, with stronger contrast.
      </p>
      <ThemeReset org={org} onSay={onSay} onReset={() => heading.current?.focus()} />

      <div className="tt-field mt-4">
        <label htmlFor={fileId}>Theme pack file (.json)</label>
        <input
          ref={picker}
          id={fileId}
          type="file"
          accept="application/json,.json"
          onClick={(e) => {
            // Allow retrying the same invalid file after editing it.
            if (problem) e.currentTarget.value = "";
          }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void readFile(f);
          }}
        />
      </div>

      {problem && (
        <div role="alert" className="mt-3">
          <p className="tt-alert">{problem.lead}</p>
          {problem.list.length > 0 && (
            <ul className="mt-2 space-y-0.5 text-[13px] text-(color:--tt-ink-soft)">
              {problem.list.slice(0, LISTED).map((e) => (
                <li key={e}>{e}</li>
              ))}
              {problem.list.length > LISTED && <li>And {problem.list.length - LISTED} more.</li>}
            </ul>
          )}
        </div>
      )}

      {pack && (
        <div className="mt-4">
          <p className="text-sm">
            <strong>{pack.name}</strong> {pack.version}, for {Object.keys(pack.modes).join(" and ")} mode
          </p>
          {failures.length > 0 && (
            <div className="mt-3">
              <p role="alert" className="tt-alert text-pretty">
                Some colors in this pack are too close together in {failures.length}{" "}
                {failures.length === 1 ? "place" : "places"}. Text, borders or focus rings there may be hard to see.
              </p>
              <ul className="mt-2 space-y-0.5 text-[13px] text-(color:--tt-ink-soft)">
                {failures.slice(0, LISTED).map((f) => (
                  <li key={`${f.mode} ${pairName(f)}`}>
                    {/* Rounded down, so a near miss never reads as the ratio it needs. */}
                    {f.mode === "dark" ? "Dark" : "Light"} mode, {f.where}: {(Math.floor(f.ratio * 10) / 10).toFixed(1)}:1, needs {f.required}:1 <span className="whitespace-nowrap">({pairName(f)})</span>
                  </li>
                ))}
                {failures.length > LISTED && <li>And {failures.length - LISTED} more.</li>}
              </ul>
              <label htmlFor={ackId} className="mt-3 flex items-start gap-2 text-[13px] text-pretty">
                <input
                  id={ackId}
                  type="checkbox"
                  className="tt-check"
                  checked={ack}
                  onChange={(e) => setAck(e.target.checked)}
                />
                <span>I understand some parts may be hard to see. Apply it anyway.</span>
              </label>
            </div>
          )}
          <button
            type="button"
            className={buttonPrimary + " mt-4"}
            disabled={failures.length > 0 && !ack}
            onClick={apply}
          >
            Apply in this browser
          </button>
        </div>
      )}
    </section>
  );
}

/* ----------------------------------------------------------- installing -- */

function InstallPanel({
  org,
  installs,
  onDone,
  onSay,
  trigger,
}: {
  org: string;
  installs: InstalledPlugin[];
  onDone: () => void;
  onSay: (m: string) => void;
  trigger: boolean;
}) {
  const [params] = useSearchParams();
  const [picking, setPicking] = useState(false);
  const [chosen, setChosen] = useState<BundleRef | null>(null);
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => api<Catalog>("GET", catalogApi),
  });
  const running = new Set(installs.map((i) => (i.bundle ? `${i.bundle.digest}/${i.bundle.key_id}` : "")));

  // A link names one version: it stands chosen once the catalog loads, until
  // the first pick or close.
  const wanted = params.get("install");
  const [linkSpent, setLinkSpent] = useState(false);
  const linked = linkSpent || !wanted
    ? undefined
    : catalog.data?.plugins.flatMap((p) => p.versions).find((v) => `${v.digest}/${v.key_id}` === wanted);
  const active = chosen ?? (linked ? { digest: linked.digest, key_id: linked.key_id } : null);
  const choose = (ref: BundleRef | null) => {
    setLinkSpent(true);
    setPicking(false);
    setChosen(ref);
  };

  const plugins = catalog.data?.plugins ?? [];

  return (
    <>
      {/* Quiet: never louder than a lead in view (#1376). */}
      {trigger && (
        <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => setPicking(true)}>
          <TtIcon name="plus" size={16} />
          Install
        </button>
      )}
      {picking && (
        <Modal title="Install from the catalog" onClose={() => setPicking(false)} width="36rem">
          {catalog.isLoading && <p className="tt-sub mt-2">Reading the catalog…</p>}
          {catalog.error && (
            <p role="alert" className="tt-alert mt-2">
              {errorText(catalog.error)}
            </p>
          )}
          {catalog.data && plugins.length === 0 && (
            <p className="tt-sub mt-2 text-pretty">
              No plugins are available to install yet. An admin of the default org adds them on the{" "}
              <Link to={catalogPath} className="tt-link">
                plugin catalog
              </Link>{" "}
              page.
            </p>
          )}
          {plugins.length > 0 && (
            <div className="mt-2 flex flex-col gap-4">
              {plugins.map((p) => (
                <div key={p.name} role="group" aria-label={p.name}>
                  <p className="tt-nm mb-2 break-words">{p.name}</p>
                  <div data-versions className="flex flex-wrap gap-2">
                    {p.versions.map((v) => {
                      const key = `${v.digest}/${v.key_id}`;
                      return (
                        <button
                          key={key}
                          type="button"
                          aria-label={`${p.name} ${v.version}${running.has(key) ? ", running" : ""}, ${v.key_id ? `signed by key ${v.key_id.slice(0, 8)}` : "unsigned"}, bundle ${v.digest.slice(0, 12)}`}
                          onClick={() => choose({ digest: v.digest, key_id: v.key_id })}
                          className="tt-card flex min-w-0 flex-col items-start gap-0.5 px-3 py-2 text-left"
                        >
                          <span className="flex items-center gap-2">
                            <span className="tt-nm tabular-nums">{v.version}</span>
                            {running.has(key) && <span className="tt-badge tt-badge-go">Running</span>}
                          </span>
                          <span className="tt-sub" title={v.key_id ? `Signed by key ${v.key_id}` : undefined}>{v.key_id ? <>Signed by key <span className="tt-mono">{v.key_id.slice(0, 8)}</span></> : "Unsigned"}</span>
                          <span className="tt-sub" title={v.digest}>
                            Bundle <span className="tt-mono">{v.digest.slice(0, 12)}</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          <div className="mt-4 flex justify-end">
            <button type="button" className={buttonQuiet} onClick={() => setPicking(false)}>
              Cancel
            </button>
          </div>
        </Modal>
      )}
      {active && (
        <ConsentDialog
          org={org}
          bundle={active}
          installs={installs}
          onClose={() => {
            // Not now from a picked version goes back to the picker, to compare another.
            const fromPicker = chosen !== null;
            choose(null);
            setPicking(fromPicker);
          }}
          onDone={(said) => {
            choose(null);
            onSay(said);
            onDone();
          }}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------- installed -- */


function InstalledCard({
  install,
  base,
  onDone,
  onSay,
}: {
  install: InstalledPlugin;
  base: string;
  onDone: () => void;
  onSay: (m: string) => void;
}) {
  const [blocked, setBlocked] = useState("");
  const [confirming, setConfirming] = useState(false);
  const approveId = useId();
  // The tick is for this pending version and what it adds: a new pending
  // upgrade, or the same version asking for more, unticks it.
  const warning = trustWarning(install.bundle, install.pending?.bundle);
  const pendingKey = install.pending?.revision ?? null;
  const [approveFor, setApproveFor] = useState<string | null>(null);
  const approveAck = pendingKey !== null && approveFor === pendingKey;
  const setApproveAck = (on: boolean) => setApproveFor(on ? pendingKey : null);
  const [dismissedUpgrade, setDismissedUpgrade] = useState("");

  const setEnabled = useMutation({
    mutationFn: (enabled: boolean) => api("POST", `${base}/${install.id}/enabled`, { enabled }),
    onSuccess: onDone,
    onError: (e) => onSay(errorText(e)),
  });
  const approve = useMutation({
    mutationFn: () => api("POST", `${base}/${install.id}/upgrade`, { approve: true, revision: install.pending?.revision }),
    onSuccess: () => {
      setApproveAck(false);
      onSay("Upgrade approved.");
      onDone();
    },
    onError: (e) => {
      setApproveAck(false);
      onSay(errorText(e));
      onDone();
    },
  });
  const rollback = useMutation({
    mutationFn: (to: BundleRef) =>
      api<InstalledPlugin>("POST", `${base}/${install.id}/rollback`, { digest: to.digest, key_id: to.key_id }),
    onSuccess: (view) => {
      setRollingBack("");
      onSay(outcome(view, "Done."));
      onDone();
    },
    onError: (e) => {
      setRollingBack("");
      onSay(errorText(e));
    },
  });
  const [rollingBack, setRollingBack] = useState("");
  const pin = (h: BundleRef) => `${h.digest}/${h.key_id}`;
  const rollbackTo = (install.history ?? []).filter((h) => !install.bundle || pin(h) !== pin(install.bundle));
  const moving = rollbackTo.find((h) => pin(h) === rollingBack);
  const revision = install.bundle ? pin(install.bundle) : install.version;
  const uninstall = useMutation({
    mutationFn: () => api("DELETE", `${base}/${install.id}`),
    onSuccess: () => {
      onSay(`Uninstalled ${install.name}.`);
      onDone();
    },
    onError: (e) => setBlocked(errorText(e)),
  });

  const health = install.health;
  return (
    <article className="p-1">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          {/* The side panel's title names the plugin; the version sits under it. */}
          <span className="tt-badge">{install.version}</span>
          {/* One status: a switched-off plugin is Disabled whatever its last health. */}
          <p className="mt-1 text-[13px] text-(color:--tt-ink-soft)">
            <PluginStatus enabled={install.enabled} health={health} />
          </p>
          {health.lastError && (
            <p className="tt-sub mt-1">
              Last error: {appWords(health.lastError)}
            </p>
          )}
          {install.provides.length > 0 && (
            <p className="mt-1 text-[13px] text-(color:--tt-ink-soft)">
              Provides: {install.provides.join(", ")}
            </p>
          )}
          <p className="tt-sub mt-1">
            {install.bundle
              ? `Bundle ${install.bundle.digest.slice(0, 12)}`
              : "Not in the catalog. It still runs from the server's plugin folder."}
          </p>
          {/* Two steps, like uninstall: the first click only asks. */}
          {moving && (
            <ConfirmDialog
              title={`Move ${install.name} to ${moving.version}?`}
              action={`${direction(moving.version, install.version) === "upgrade" ? "Confirm upgrade to" : "Confirm rollback to"} ${moving.version}`}
              danger={direction(moving.version, install.version) !== "upgrade"}
              blocked={rollback.isPending}
              onConfirm={() => {
                setRollingBack("");
                rollback.mutate(moving);
              }}
              onCancel={() => setRollingBack("")}
            >
              {`It moves from ${install.version} to ${moving.version}.`} {trustWarning(install.bundle, moving)}
              <span className="block break-all">Bundle {moving.digest} · {moving.key_id || "unsigned"}</span>
            </ConfirmDialog>
          )}
          {rollbackTo.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {rollbackTo.map((h) => (
                <button
                  key={pin(h)}
                  type="button"
                  className={buttonQuiet}
                  disabled={rollback.isPending}
                  onClick={() => setRollingBack(pin(h))}
                >
                  {direction(h.version, install.version) === "upgrade" ? "Upgrade to" : "Roll back to"} {h.version} · {h.digest.slice(0, 10)} · {h.key_id || "unsigned"}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            className={buttonQuiet}
            disabled={setEnabled.isPending}
            onClick={() => setEnabled.mutate(!install.enabled)}
          >
            {install.enabled ? "Disable" : "Re-enable"}
          </button>
          <button type="button" className={buttonQuiet} onClick={() => setConfirming(true)}>
            Uninstall…
          </button>
        </div>
      </div>

      {confirming && (
        <ConfirmDialog
          title={`Uninstall ${install.name}?`}
          action="Uninstall for good"
          blocked={uninstall.isPending}
          onConfirm={() => {
            setConfirming(false);
            uninstall.mutate();
          }}
          onCancel={() => setConfirming(false)}
        >
          Uninstalling destroys this plugin's stored data and its encrypted
          secrets. They cannot be recovered. Disabling it is reversible;
          this is not.
        </ConfirmDialog>
      )}
      {blocked && (
        <p role="alert" className="tt-alert mt-3 text-pretty">
          {blocked}
        </p>
      )}

      {install.grants.length === 0 ? (
        <p className="mt-4 text-[13px] text-(color:--tt-ink-soft)">
          <strong>What it is allowed to do:</strong> nothing.
        </p>
      ) : (
        <div className="mt-4">
          <p className="text-[13px] font-bold text-(color:--tt-ink-soft)">
            What it is allowed to do ({install.grants.length})
          </p>
          <GrantList grants={install.grants} />
        </div>
      )}

      <SettingsPanel
        key={revision}
        queryKey={["plugin-settings", `${base}/${install.id}/settings`, revision]}
        onSay={onSay}
      />

      {install.pending && dismissedUpgrade === install.pending.revision && (
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-(--tt-line) pt-3 text-sm text-(color:--tt-ink-soft)">
          <span>Version {install.pending.version} still awaits approval. Current capabilities remain in effect.</span>
          <button type="button" className={buttonQuiet} onClick={() => setDismissedUpgrade("")}>Review upgrade</button>
        </div>
      )}
      {install.pending && dismissedUpgrade !== install.pending.revision && (
        <div className="tt-card tt-pad mt-4">
          <h3 className="tt-h2">
            Version {install.pending.version} is waiting for you
          </h3>
          <p className="mt-1 text-[13px] text-(color:--tt-ink-soft) text-pretty">
            It asks for more than {install.name} has now. Until you approve it,
            the plugin keeps running on {install.version} under the capabilities
            already in force.
          </p>
          {install.pending.added.length > 0 && (
            <>
              <p className="mt-3 text-[13px] font-bold">It would gain:</p>
              <GrantList grants={install.pending.added} tone="add" />
            </>
          )}
          {install.pending.removed.length > 0 && (
            <>
              <p className="mt-3 text-[13px] font-bold">It would give up:</p>
              <GrantList grants={install.pending.removed} tone="drop" />
            </>
          )}
          {warning && <p role="alert" className="tt-alert mt-3">{warning}</p>}
          {/*
            Approval is never the default action. Keeping the current grants is
            the primary control and the first in the tab order; approving is
            quiet, comes second, is not autofocused, and is inert until the
            checkbox beside it is ticked — so no single keystroke can widen a
            plugin's capabilities.
          */}
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button
              type="button"
              className={buttonPrimary}
              onClick={() => {
                setApproveAck(false);
                setDismissedUpgrade(install.pending!.revision);
              }}
            >
              Dismiss for now
            </button>
            {/* One unit, so narrow widths stack the checkbox right above the
                button it gates instead of wrapping them apart. */}
            <div data-approval className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:gap-3">
              <label htmlFor={approveId} className="flex items-start gap-2 text-[13px]">
                <input
                  id={approveId}
                  type="checkbox"
                  className="tt-check"
                  checked={approveAck}
                  onChange={(e) => setApproveAck(e.target.checked)}
                />
                <span>I grant the additional capabilities above.</span>
              </label>
              <button
                type="button"
                className={buttonQuiet}
                disabled={!approveAck || approve.isPending}
                onClick={() => approve.mutate()}
              >
                Approve the upgrade
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  );
}

/* -------------------------------------------------------------- settings -- */

type SettingsKey = [scope: "plugin-settings", url: string, revision: string];
type Draft = Record<string, string | boolean>;

/**
 * The form a plugin's manifest declares, fetched when managing the install. A
 * secret is write-only: the field starts empty whatever is stored, typing
 * replaces it, and clearing is its own explicit act.
 */
function SettingsPanel({ queryKey, onSay }: { queryKey: SettingsKey; onSay: (m: string) => void }) {
  const current = useQuery({
    queryKey,
    queryFn: () => api<PluginSettings>("GET", queryKey[1]),
    retry: false,
  });
  if (current.isLoading) return <p className="mt-3 text-[13px] text-(color:--tt-ink-mute)">Reading the settings…</p>;
  if (!current.data || Object.keys(current.data.schema?.properties ?? {}).length === 0) {
    if (!current.error) return null;
    return (
      <div role="alert" className="tt-alert mt-3 flex flex-wrap items-center gap-2">
        <span>{errorText(current.error)}</span>
        <button type="button" className={buttonQuiet} disabled={current.isFetching} onClick={() => void current.refetch()}>Retry settings</button>
      </div>
    );
  }
  return (
    <SettingsEditor
      key={current.data.revision}
      data={current.data}
      queryKey={queryKey}
      readError={current.error}
      onSay={onSay}
      onRefresh={() => void current.refetch({ throwOnError: false })}
    />
  );
}

function initialDraft(data: PluginSettings): Draft {
  const next: Draft = {};
  for (const [name, f] of Object.entries(data.schema?.properties ?? {})) {
    if (f.format === "secret") next[name] = "";
    else {
      const v = data.values[name] ?? f.default;
      next[name] = f.type === "boolean" ? v === true : v === undefined ? "" : String(v);
    }
  }
  return next;
}

function SettingsEditor({
  data,
  queryKey,
  onSay,
  onRefresh,
  readError,
}: {
  data: PluginSettings;
  queryKey: SettingsKey;
  onSay: (m: string) => void;
  onRefresh: () => void;
  readError: unknown;
}) {
  const idBase = useId();
  const qc = useQueryClient();
  const [edits, setEdits] = useState<Draft>({});
  const draft = { ...initialDraft(data), ...edits };
  const [clearing, setClearing] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const props = Object.entries(data.schema?.properties ?? {});
  const required = new Set(data.schema?.required ?? []);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {};
      for (const [name, f] of props) {
        const v = draft[name];
        if (f.format === "secret") {
          if (typeof v === "string" && v !== "") body[name] = v;
          else if (clearing[name]) body[name] = null;
        } else if (f.type === "boolean") body[name] = v === true;
        else if (typeof v === "string" && v !== "") body[name] = f.type === "string" ? v : Number(v);
      }
      return api<PluginSettings>("PUT", queryKey[1], body, { "Plugin-Revision": data.revision });
    },
    onSuccess: (updated) => {
      qc.setQueryData(queryKey, updated);
      setEdits({});
      setClearing({});
      setErrors({});
      onSay("Settings saved.");
      // The PUT supplied the confirmed settings. Readback errors stay with the query.
      onRefresh();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) {
        setEdits({});
        setClearing({});
        onRefresh();
      }
      setErrors(e instanceof ApiError && e.fields ? e.fields : {});
      onSay(errorText(e));
    },
  });

  return (
    <form
      className="mt-3 space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <p className="text-[13px] font-bold text-(color:--tt-ink-soft)">Settings</p>
      {!!readError && <div role="alert" className="tt-alert flex flex-wrap items-center gap-2">
        <span>{errorText(readError)}</span>
        <button type="button" className={buttonQuiet} onClick={onRefresh}>Retry settings</button>
      </div>}
      {props.map(([name, f]) => {
        const id = `${idBase}-${name}`;
        const errId = `${id}-error`;
        const hintId = `${id}-hint`;
        const reqId = `${id}-required`;
        const isRequired = required.has(name) && f.type !== "boolean";
        const label = f.title || name;
        const described = [isRequired ? reqId : "", f.description ? hintId : "", errors[name] ? errId : ""].filter(Boolean).join(" ") || undefined;
        const common = {
          id,
          disabled: save.isPending,
          "aria-required": isRequired || undefined,
          "aria-invalid": errors[name] ? true : undefined,
          "aria-describedby": described,
        };
        const set = (v: string | boolean) => {
          setEdits((current) => {
            const next = { ...current };
            if (v === initialDraft(data)[name]) delete next[name];
            else next[name] = v;
            return next;
          });
          // Editing a refused field is the answer to its message.
          setErrors((e) => {
            const rest = { ...e };
            delete rest[name];
            return rest;
          });
        };
        const secret = data.secrets[name];
        return (
          <div key={name}>
            {f.type === "boolean" ? (
              <label htmlFor={id} className="flex items-center gap-2.5 text-sm">
                <span className="mr-auto">{label}</span>
                <input type="checkbox" role="switch" className="tt-switch" {...common} checked={draft[name] === true} onChange={(e) => set(e.target.checked)} />
              </label>
            ) : (
              <>
                <label htmlFor={id} className="tt-field mb-1">
                  {label}
                  {f.format === "secret" && (
                    <span className="ml-2 normal-case tracking-normal">
                      {secret?.undecryptable
                        ? "Set, but no configured key opens it"
                        : secret?.set && !clearing[name]
                          ? "Set"
                          : clearing[name]
                            ? "Will be cleared"
                            : "Not set"}
                    </span>
                  )}
                </label>
                {f.format === "secret" ? (
                  <div className="flex gap-2">
                    <input
                      type="password"
                      autoComplete="new-password"
                      className="tt-input touch-hit w-full"
                      placeholder={secret?.set ? "Type to replace it" : "Type to set it"}
                      {...common}
                      value={String(draft[name] ?? "")}
                      onChange={(e) => set(e.target.value)}
                    />
                    {secret?.set && (
                      <button
                        type="button"
                        className={buttonQuiet}
                        disabled={save.isPending}
                        aria-pressed={clearing[name] === true}
                        onClick={() => {
                          set("");
                          setClearing((c) => ({ ...c, [name]: !c[name] }));
                        }}
                      >
                        Clear {label}
                      </button>
                    )}
                  </div>
                ) : f.enum ? (
                  <select className="tt-select touch-hit w-full" {...common} value={String(draft[name] ?? "")} onChange={(e) => set(e.target.value)}>
                    {!required.has(name) && <option value="">Default</option>}
                    {required.has(name) && draft[name] === "" && <option value="">Choose one</option>}
                    {f.enum.map((o) => (
                      <option key={String(o)} value={String(o)}>
                        {String(o)}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type={f.type === "string" ? "text" : "number"}
                    step={f.type === "integer" ? 1 : f.type === "number" ? "any" : undefined}
                    className="tt-input touch-hit w-full"
                    {...common}
                    value={String(draft[name] ?? "")}
                    onChange={(e) => set(e.target.value)}
                  />
                )}
              </>
            )}
            {isRequired && (
              <p id={reqId} className="mt-1 text-[12px] text-(color:--tt-ink-soft)">
                Required
              </p>
            )}
            {f.description && (
              <p id={hintId} className="mt-1 text-[12px] text-(color:--tt-ink-soft)">
                {f.description}
              </p>
            )}
            {errors[name] && (
              <p id={errId} role="alert" className="tt-alert mt-1">
                {label} {errors[name]}
              </p>
            )}
          </div>
        );
      })}
      <button type="submit" className={buttonPrimary} disabled={save.isPending}>
        {save.isPending ? "Saving settings…" : "Save settings"}
      </button>
    </form>
  );
}

// Kept on every card, even when the banner above has already said no health
// is observable: a missing badge here reads as "fine", the same lie this
// screen exists to not tell. Repeating "Not observable" on each card is a
// little noisy, but it is honest at the one place an operator's eye actually
// lands — the card for the plugin they're looking at — without them having to
// remember a banner they scrolled past.
/** One status. Off is a quiet Disabled, and its reason says whether an operator or the breaker switched it off. */
function PluginStatus({ enabled, health }: { enabled: boolean; health: InstalledPlugin["health"] }) {
  if (enabled) return <HealthBadge health={health} />;
  return (
    <>
      <span className="tt-badge">Disabled</span>
      {health.reason && <> — {appWords(health.reason)}</>}
    </>
  );
}

function HealthBadge({ health }: { health: InstalledPlugin["health"] }) {
  const word =
    health.state === "healthy"
      ? "Running"
      : health.state === "degraded"
        ? "Degraded"
        : health.state === "unknown"
          ? "Not observable"
          : "Disabled";
  const tone =
    health.state === "healthy" ? "tt-badge tt-badge-go" : health.state === "disabled" ? "tt-badge tt-badge-stop" : "tt-badge";
  return (
    <>
      <strong className={tone}>{word}</strong>
      {health.reason && <> — {appWords(health.reason)}</>}
    </>
  );
}
