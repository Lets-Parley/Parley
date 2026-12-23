import { useDocumentTitle, useToast } from "../lib/ui";
import { useId, useRef, useState, type DragEvent } from "react";
import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiNoContent, ApiError, errorText, NetworkError, type OrgMembership } from "../lib/api";
import type { Catalog, CatalogVersion, DescribedGrant, InstalledPlugin } from "../lib/plugins";
import { direction } from "../lib/plugins";
import { catalogApi, pluginsApi, pluginsPath } from "../lib/paths";
import { Link } from "react-router-dom";
import { Modal, buttonPrimary, buttonQuiet } from "../components/Modal";
import { GrantList } from "../components/GrantList";
import { AdminFrame } from "../components/AdminFrame";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ConsentDialog } from "../components/ConsentDialog";
import { TtIcon } from "../components/TtIcon";

/**
 * Uploads a bundle as the raw body; its type is not JSON on purpose (see
 * catalog.go). `added` is false when the bundle was already held.
 */
async function uploadBundle(file: Blob): Promise<{ added: boolean; name: string; version: string }> {
  let resp: Response;
  try {
    resp = await fetch(`${catalogApi}/bundles`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/vnd.parley.bundle" },
      body: file,
    });
  } catch (e) {
    throw new NetworkError(e instanceof Error ? e.message : "network failure");
  }
  if (resp.status === 413) throw new ApiError(413, "That bundle is too large to upload.");
  if (!resp.ok) {
    const data = (await resp.json().catch(() => undefined)) as { error?: string } | undefined;
    throw new ApiError(resp.status, data?.error ?? "The upload failed.");
  }
  const body = (await resp.json().catch(() => undefined)) as
    | { name?: string; versions?: { version?: string }[] }
    | undefined;
  return { added: resp.status !== 200, name: body?.name ?? "", version: body?.versions?.[0]?.version ?? "" };
}

/** A digest is too long to read whole: its ends identify it at a glance. */
function shortDigest(d: string): string {
  return d.length > 20 ? `${d.slice(0, 12)}…${d.slice(-6)}` : d;
}

type Drag = "idle" | "over" | "many";

/** One file of an upload batch and what became of it. */
type Result = { file: string; ok: boolean; kind: "added" | "held" | "refused"; text: string };

/** One sentence for the whole batch, e.g. "2 added, 1 already there, 1 refused." */
function summary(results: Result[]): string {
  if (results.length === 0) return "";
  const n = (k: Result["kind"]) => results.filter((r) => r.kind === k).length;
  return [
    n("added") && `${n("added")} added`,
    n("held") && `${n("held")} already there`,
    n("refused") && `${n("refused")} refused`,
  ]
    .filter(Boolean)
    .join(", ") + ".";
}

/**
 * A box whose lid lifts and an arrow that drops in while a bundle is held over
 * the zone. Under reduced motion the same end state is shown without movement.
 */
function BundleIcon({ drag }: { drag: Drag }) {
  const open = drag === "over";
  const move = "motion-safe:transition-transform motion-safe:duration-[var(--dur-lift)] motion-safe:ease-[var(--ease-spring)]";
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-10 w-10 overflow-visible" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 11v7l8 4 8-4v-7M4 11l8 4 8-4M12 15v7" />
      <path d="M4 11l8-4 8 4" className={`${move} ${open ? "-translate-y-[3px]" : ""}`} />
      <path
        d="M12 1v6m-3-3 3 3 3-3"
        className={`${move} ${open ? "translate-y-[4px]" : drag === "many" ? "opacity-0" : "opacity-60"}`}
      />
    </svg>
  );
}

function Spinner() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="h-8 w-8 motion-safe:animate-spin" fill="none" stroke="currentColor" strokeWidth="2.5">
      <path d="M21 12a9 9 0 1 1-9-9" strokeLinecap="round" />
    </svg>
  );
}

function CopyDigest({ digest }: { digest: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="tt-link"
      onClick={() => {
        void navigator.clipboard?.writeText(digest).then(() => setCopied(true));
      }}
    >
      {copied ? "Copied" : "Copy digest"}
    </button>
  );
}

/**
 * The instance plugin catalog (catalog.html). Everyone in an org can browse
 * it; only the default org's admins are offered the upload, and the server
 * refuses it to anyone else regardless. Capability copy is the server's,
 * never written here.
 */
export function CatalogPage() {
  useDocumentTitle("Plugin catalog - Parley");
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");
  const [type, setType] = useState<"" | "kinds" | "other">("");
  const catalog = useQuery({
    queryKey: ["catalog"],
    queryFn: () => api<Catalog>("GET", catalogApi),
    retry: false,
  });

  const plugins = catalog.data?.plugins ?? [];
  // The orgs this person administers, each a place a version can be installed.
  const myOrgs = useQuery({
    queryKey: ["my-orgs"],
    queryFn: () => api<OrgMembership[]>("GET", "/api/orgs"),
    retry: false,
  });
  const adminOrgs = Array.isArray(myOrgs.data) ? myOrgs.data.filter((o) => o.role === "admin") : [];
  // What each of those orgs already runs, so a card can say Install, Upgrade
  // or Installed instead of leaving that to a click-through.
  const installed = useQueries({
    queries: adminOrgs.map((o) => ({
      queryKey: ["catalog-installs", o.slug],
      queryFn: () => api<{ installs?: InstalledPlugin[] }>("GET", pluginsApi(o.slug)),
      retry: false,
    })),
  });
  const installsIn = Object.fromEntries(adminOrgs.map((o, i) => [o.slug, installed[i]?.data?.installs ?? []]));
  const orgs = Array.isArray(myOrgs.data) ? myOrgs.data : [];
  const settled = installed.every((q) => !q.isPending);
  // An org whose installs could not be read is not "nothing installed": an
  // Install there could clobber a running version, so it offers no action.
  const unread = adminOrgs.filter((_, i) => installed[i]?.isError);
  const installable = adminOrgs.filter((o) => !unread.includes(o));
  const noAdmin = myOrgs.isSuccess && adminOrgs.length === 0;
  const q = query.trim().toLowerCase();
  const latestOf = (p: { versions: CatalogVersion[] }) => [...p.versions].sort(byVersionDesc)[0];
  const shown = plugins.filter((p) => {
    const kinds = (latestOf(p)?.provides ?? []).length > 0;
    return (!q || p.name.toLowerCase().includes(q)) && (!type || (type === "kinds") === kinds);
  });
  const filtered = !!q || !!type;

  return (
    <AdminFrame current="catalog" crumbs={[{ label: "Catalog" }]}>
      <div data-admin-head="">
        <h1>Catalog</h1>
        {catalog.data?.can_upload && (
          <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => setAdding(true)}>
            <TtIcon name="upload" size={16} />
            Add a bundle
          </button>
        )}
      </div>
      <p className="tt-sub -mt-2 max-w-prose">
        Plugins this server holds, for any org to install. Details shows who signed each version.
      </p>
      <div className="tt-toolbar">
        <div className="tt-search">
          <TtIcon name="search" size={16} />
          <input className="tt-input touch-hit" type="search" placeholder="Find a plugin" aria-label="Find a plugin" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        <label className="tt-field">
          Type
          <select className="tt-select touch-hit" value={type} onChange={(e) => setType(e.target.value as typeof type)}>
            <option value="">All plugins</option>
            <option value="kinds">Room kinds</option>
            <option value="other">Other plugins</option>
          </select>
        </label>
        <span className="tt-sp" />
        {plugins.length > 0 && noAdmin && (
          <span role="note" className="tt-sub">
            Installing needs org admin rights. Ask an admin of{" "}
            {orgs.length === 0 ? "an org" : orgs.length === 1 ? orgs[0].name : "your org"} to install from here.
          </span>
        )}
        {adminOrgs[0] && (
          <Link to={pluginsPath(adminOrgs[0].slug)} className={buttonQuiet + " inline-flex items-center gap-1.5"}>
            <TtIcon name="admin" size={16} />
            Installed plugins
          </Link>
        )}
      </div>

      {unread.length > 0 && (
        <p role="alert" className="tt-alert">
          Could not read what {unread.map((o) => o.name).join(", ")} already {unread.length === 1 ? "runs" : "run"}, so installing there is off. Reload the page to try again.
        </p>
      )}
      {catalog.isPending && <p role="status" className="tt-sub">Loading the catalog…</p>}
      {catalog.isError && (
        <div role="alert" className="tt-alert flex flex-wrap items-center gap-3">
          <p>{errorText(catalog.error)}</p>
          <button type="button" className={buttonQuiet} onClick={() => void catalog.refetch()}>
            Try again
          </button>
        </div>
      )}
      {catalog.data && shown.length === 0 && (
        <div className="tt-card" data-empty="">
          <div className="tt-empty">
            {filtered && plugins.length > 0 ? (
              <>
                <h2>No plugins match</h2>
                <p>Nothing in the catalog matches that search and type.</p>
                <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => { setQuery(""); setType(""); }}>
                  <TtIcon name="x" size={16} />
                  Clear search
                </button>
              </>
            ) : (
              <>
                <h2>The catalog is empty</h2>
                <p>
                  {catalog.data.can_upload
                    ? "Add the first signed bundle, and every org on this server can install it."
                    : "An admin of the default org adds bundles here. Once one does, your org can install it."}
                </p>
                {catalog.data.can_upload && (
                  <button type="button" className={buttonPrimary + " inline-flex items-center gap-1.5"} onClick={() => setAdding(true)}>
                    <TtIcon name="upload" size={16} />
                    Add a bundle
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {shown.length > 0 && (
        <div className="tt-grid" aria-label={`Available plugins (${shown.length})`} role="list">
          {shown.map((p) => (
            <div role="listitem" key={p.name} className="flex">
              <PluginCard name={p.name} versions={p.versions} adminOrgs={installable} installsIn={installsIn} settled={settled} canUpload={!!catalog.data?.can_upload} />
            </div>
          ))}
        </div>
      )}
      {adding && <AddBundle onClose={() => setAdding(false)} />}
    </AdminFrame>
  );
}

/**
 * "Add a bundle": one labeled file input inside a drop zone. Choosing files is
 * the upload: each is checked and sent in turn, one result per file, and the
 * input empties at the end whatever the answers. A success is only claimed
 * once the server has verified the bundle.
 */
function AddBundle({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient();
  const fileId = useId();
  const hintId = useId();
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState("");
  const [drag, setDrag] = useState<Drag>("idle");
  // Enter and leave fire for every child the pointer crosses; the zone counts
  // them so it only goes idle when the pointer has really left it.
  const depth = useRef(0);
  const [results, setResults] = useState<Result[]>([]);
  const choose = async (files: File[]) => {
    if (files.length === 0 || uploading) return;
    setResults([]);
    const add = (r: Result) => setResults((rs) => [...rs, r]);
    for (const f of files) {
      if (!f.name.toLowerCase().endsWith(".parley")) {
        add({ file: f.name, ok: false, kind: "refused", text: `“${f.name}” is not a .parley bundle. Choose a file ending in .parley.` });
        continue;
      }
      setUploading(f.name);
      try {
        const got = await uploadBundle(f);
        add({
          file: f.name,
          ok: true,
          kind: got.added ? "added" : "held",
          text: got.added ? `Added ${f.name} to the catalog.` : `${got.name} ${got.version} is already in the catalog.`,
        });
      } catch (e) {
        add({ file: f.name, ok: false, kind: "refused", text: errorText(e) });
      }
    }
    setUploading("");
    if (input.current) input.current.value = "";
    await qc.invalidateQueries({ queryKey: ["catalog"] });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    depth.current = 0;
    setDrag("idle");
    void choose(Array.from(e.dataTransfer.files ?? []));
  };
  return (
    <Modal title="Add a bundle" onClose={onClose} width="32rem">
      {/* The file input is the control; the zone around it only takes a drop. */}
      <div
        data-drop-zone=""
        className="tt-drop mt-3"
        aria-busy={!!uploading}
        data-drag={drag}
        onDragEnter={(e) => {
          e.preventDefault();
          depth.current += 1;
          setDrag((e.dataTransfer?.items?.length ?? 1) > 1 ? "many" : "over");
        }}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={() => {
          depth.current = Math.max(0, depth.current - 1);
          if (depth.current === 0) setDrag("idle");
        }}
        onDrop={onDrop}
      >
        <span aria-hidden className="pointer-events-none">
          {uploading ? <Spinner /> : <BundleIcon drag={drag} />}
        </span>
        {drag !== "idle" && (
          <span className="tt-nm pointer-events-none">
            {drag === "over" ? "Release to add it to the catalog" : "Release to add them to the catalog"}
          </span>
        )}
        <label htmlFor={fileId} className="tt-field items-center">
          A signed .parley file
        </label>
        <span id={hintId} className="tt-hint">
          Drop it here or choose it. Up to 16 MiB each; several at once upload as soon as you choose them.
        </span>
        <input
          ref={input}
          id={fileId}
          type="file"
          accept=".parley"
          aria-describedby={hintId}
          disabled={!!uploading}
          multiple
          onChange={(e) => void choose(Array.from(e.target.files ?? []))}
        />
      </div>
      {/* Always rendered, so the live region exists before the first upload; it
          takes no room until there is something to say. */}
      <div data-upload-result className={(uploading || results.length ? "mt-3 " : "") + "max-h-48 overflow-y-auto"}>
        {/* One polite region carries progress, the summary and every row. */}
        <div role="status" aria-live="polite">
          {(uploading || results.length > 0) && <p className="tt-nm">{uploading ? `Uploading ${uploading}…` : summary(results)}</p>}
          {results.length > 0 && (
            <ul className="mt-1 flex flex-col gap-1">
              {results.map((r, i) => (
                <li key={i} className="flex items-baseline gap-2">
                  <span className={r.ok ? "tt-badge tt-badge-go" : "tt-badge tt-badge-stop"}>{r.ok ? "Done" : "Refused"}</span>
                  <span className={"min-w-0 break-words " + (r.ok ? "tt-nm" : "tt-alert")}>
                    {r.ok || r.text.includes(r.file) ? "" : <span className="tt-sub">{r.file}: </span>}
                    {r.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" data-lead="" className={buttonPrimary} onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

/** Newest first by major.minor.patch. */
function byVersionDesc(a: CatalogVersion, b: CatalogVersion): number {
  const d = direction(a.version, b.version);
  return d === "upgrade" ? -1 : d === "rollback" ? 1 : 0;
}

const grantKey = (g: DescribedGrant) => (g.scope ? `${g.capability} ${g.scope}` : g.capability);

/** What a version asks for beyond, and gives up from, the one before it. */
function changes(v: CatalogVersion, before: CatalogVersion | undefined): string {
  if (!before) return "";
  const now = new Set(v.grants.map(grantKey));
  const then = new Set(before.grants.map(grantKey));
  const adds = [...now].filter((k) => !then.has(k));
  const drops = [...then].filter((k) => !now.has(k));
  return [adds.length ? `adds ${adds.join(", ")}` : "", drops.length ? `drops ${drops.join(", ")}` : ""]
    .filter(Boolean)
    .join("; ");
}

const signer = (keyId: string) => (keyId ? `key ${keyId.slice(0, 8)}` : "Unsigned");

/**
 * One plugin as a card: neutral art, name and latest version, who signed it,
 * what it provides and how much it asks for; Details opens every version and
 * its grants, and the action opens Install, which picks the org explicitly.
 */
function PluginCard({
  name,
  versions,
  adminOrgs,
  installsIn,
  settled,
  canUpload,
}: {
  name: string;
  versions: CatalogVersion[];
  adminOrgs: OrgMembership[];
  installsIn: Record<string, InstalledPlugin[]>;
  settled: boolean;
  canUpload: boolean;
}) {
  const headId = useId();
  const [open, setOpen] = useState<"details" | "install" | null>(null);
  const sorted = [...versions].sort(byVersionDesc);
  const latest = sorted[0];
  const provides = latest.provides ?? [];
  // A plugin that provides one room kind is called what that kind is called.
  const title = provides.length === 1 ? provides[0] : name;
  // Where it already runs, among the orgs this person administers.
  const where = adminOrgs.filter((o) => installsIn[o.slug]?.some((p) => p.name === name));
  const first = adminOrgs[0];
  const running = first ? installsIn[first.slug]?.find((p) => p.name === name) : undefined;
  const upgradable = running && direction(latest.version, running.version) === "upgrade";
  return (
    <section aria-labelledby={headId} className="tt-card tt-plug w-full">
      <div className="tt-plug-head">
        <span className="tt-art" aria-hidden>
          <TtIcon name="catalog" />
        </span>
        <h2 id={headId}>
          {title} <span className="tt-badge">{latest.version}</span>
        </h2>
      </div>
      <p className="tt-sub">
        {title !== name && `${name} · `}{latest.key_id ? "Signed" : "Unsigned"} · {provides.length ? "Room kind" : "Plugin"} ·{" "}
        {sorted.length} {sorted.length === 1 ? "version" : "versions"}
      </p>
      {provides.length > 1 && (
        <p className="tt-sub">
          Provides <strong>{provides.join(", ")}</strong>
        </p>
      )}
      <p className="tt-sub">
        {latest.grants.length === 0 ? "Asks for no capabilities." : `Asks for ${latest.grants.length} ${latest.grants.length === 1 ? "capability" : "capabilities"}.`}
      </p>
      {settled && where.length > 0 && (
        <div className="tt-badges">
          {where.map((o) => (
            <span key={o.slug} className="tt-badge tt-badge-go">
              Installed in {o.name}
            </span>
          ))}
        </div>
      )}
      <div className="tt-plug-foot">
        <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => setOpen("details")} aria-label={`Details for ${title}`}>
          <TtIcon name="info" size={16} />
          Details
        </button>
        <span className="flex-1" />
        {first && !settled && <span className="tt-sub">Checking…</span>}
        {first && settled && (
          <button type="button" className={buttonQuiet + " inline-flex items-center gap-1.5"} onClick={() => setOpen("install")} aria-label={`${upgradable ? "Upgrade" : "Install"} ${title}`}>
            <TtIcon name={upgradable ? "refresh" : "download"} size={16} />
            {upgradable ? "Upgrade" : "Install"}
          </button>
        )}
      </div>
      {open === "details" && <Details canUpload={canUpload} name={title === name ? name : `${title} (${name})`} sorted={sorted} onClose={() => setOpen(null)} />}
      {open === "install" && <Install name={name} title={title} sorted={sorted} adminOrgs={adminOrgs} installsIn={installsIn} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** Every version, what it changes, its signer and digest, and what the latest may do. */
function Details({ name, sorted, canUpload, onClose }: {
  name: string;
  sorted: CatalogVersion[];
  canUpload: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [selected, setSelected] = useState<CatalogVersion | null>(null);
  const remove = useMutation({
    mutationFn: ({ digest, key_id }: CatalogVersion) => apiNoContent("DELETE", `${catalogApi}/bundles`, { digest, key_id }),
    onSuccess: (_, version) => {
      onClose();
      toast(`Removed ${name} ${version.version} from the catalog.`);
      void qc.invalidateQueries({ queryKey: ["catalog"] });
    },
  });
  if (canUpload && selected) return (
    <ConfirmDialog
      title={`Remove ${name} ${selected.version}?`}
      action={remove.isPending ? "Removing…" : "Remove bundle"}
      blocked={remove.isPending}
      onCancel={() => {
        if (remove.isPending) return;
        remove.reset();
        setSelected(null);
      }}
      onConfirm={() => remove.mutate(selected)}
    >
      <p>This permanently removes the bundle for every org. You cannot upload it again. Installed, pending and rollback versions are protected.</p>
      <p className="mt-3 break-all">{selected.key_id ? `Signing key ${selected.key_id}` : "Unsigned"}</p>
      <p className="break-all">Digest {selected.digest}</p>
      {remove.isError && <p role="alert" className="tt-alert mt-3">{errorText(remove.error)}</p>}
    </ConfirmDialog>
  );
  const latest = sorted[0];
  return (
    <Modal title={name} onClose={onClose} width="40rem">
      <h3 className="tt-gh">What {latest.version} may do</h3>
      {latest.grants.length > 0 ? <GrantList grants={latest.grants} /> : <p className="tt-sub mt-2">Asks for no capabilities.</p>}
      <h3 className="tt-gh">Versions</h3>
      <div className="overflow-x-auto">
        <table className="tt-table">
          <caption className="sr-only">Versions of {name}</caption>
          <thead>
            <tr>
              <th scope="col">Version</th>
              <th scope="col">Signer</th>
              <th scope="col">Digest</th>
              <th scope="col" className="tt-hide-sm">Published</th>
              {canUpload && <th scope="col">Action</th>}
            </tr>
          </thead>
          <tbody>
            {sorted.map((v, i) => {
              const diff = changes(v, sorted[i + 1]);
              return (
                <tr key={`${v.digest}/${v.key_id}`}>
                  <td>
                    <span className="tt-nm tabular-nums">{v.version}</span>
                    {diff && <span className="tt-sub block">{diff}</span>}
                  </td>
                  <td>
                    <span className="tt-badge">{signer(v.key_id)}</span>
                  </td>
                  <td>
                    <details>
                      <summary className="tt-sub cursor-pointer">Verify</summary>
                      <span className="tt-mono block" title={v.digest}>
                        {shortDigest(v.digest)}
                      </span>
                      <CopyDigest digest={v.digest} />
                    </details>
                  </td>
                  <td className="tt-hide-sm tt-sub tabular-nums">{v.published_at ? new Date(v.published_at).toLocaleDateString() : ""}</td>
                  {canUpload && (
                    <td>
                      <button type="button" className={buttonQuiet} onClick={() => setSelected(v)}
                        aria-label={`Remove ${v.version} · ${signer(v.key_id)} · ${shortDigest(v.digest)}`}>
                        Remove
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" data-lead="" className={buttonPrimary} onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

/**
 * Install picks the org and the version explicitly and says what that org
 * runs now; the action then opens the consent for exactly that org.
 */
function Install({
  name,
  title,
  sorted,
  adminOrgs,
  installsIn,
  onClose,
}: {
  name: string;
  /** What the card calls it. */
  title: string;
  sorted: CatalogVersion[];
  adminOrgs: OrgMembership[];
  installsIn: Record<string, InstalledPlugin[]>;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const [chosenOrg, setChosenOrg] = useState(adminOrgs[0].slug);
  const [chosenVersion, setChosenVersion] = useState(`${sorted[0].digest}/${sorted[0].key_id}`);
  const [consent, setConsent] = useState(false);
  const selectedOrg = adminOrgs.find((o) => o.slug === chosenOrg) ?? adminOrgs[0];
  const selectedVersion = sorted.find((v) => `${v.digest}/${v.key_id}` === chosenVersion) ?? sorted[0];
  const current = installsIn[selectedOrg.slug]?.find((p) => p.name === name);
  const installed = current?.bundle?.digest === selectedVersion.digest && current.bundle.key_id === selectedVersion.key_id;
  const move = current ? direction(selectedVersion.version, current.version) : "install";
  const verb = move === "upgrade" ? "Upgrade" : move === "rollback" ? "Roll back" : current ? "Switch" : "Install";
  const action = !current ? `Install in ${selectedOrg.name}` : move === "upgrade" || move === "rollback" ? `${verb} ${selectedOrg.name} to ${selectedVersion.version}` : `Switch bundle in ${selectedOrg.name}`;
  if (consent)
    return (
      <ConsentDialog
        org={selectedOrg.slug}
        orgName={selectedOrg.name}
        bundle={{ digest: selectedVersion.digest, key_id: selectedVersion.key_id }}
        installs={installsIn[selectedOrg.slug] ?? []}
        onClose={() => setConsent(false)}
        onDone={(said) => {
          onClose();
          toast(`${selectedOrg.name}: ${said}`);
          void qc.invalidateQueries({ queryKey: ["catalog-installs", selectedOrg.slug] });
          void qc.invalidateQueries({ queryKey: ["plugins", selectedOrg.slug] });
        }}
      />
    );
  return (
    <Modal title={title === name ? `Install ${name}` : `Install ${title} (${name})`} onClose={onClose} width="32rem">
      <div className="tt-sel-row mt-3">
        <label className="tt-field">
          Organization
          <select className="tt-select touch-hit" aria-label={`Organization for ${title}`} value={selectedOrg.slug} onChange={(e) => setChosenOrg(e.target.value)}>
            {adminOrgs.map((o) => (
              <option key={o.slug} value={o.slug}>{o.name}</option>
            ))}
          </select>
        </label>
        <label className="tt-field">
          Version
          <select className="tt-select touch-hit" aria-label={`Version for ${title}`} value={`${selectedVersion.digest}/${selectedVersion.key_id}`} onChange={(e) => setChosenVersion(e.target.value)}>
            {sorted.map((v, i) => (
              <option key={`${v.digest}/${v.key_id}`} value={`${v.digest}/${v.key_id}`}>
                {v.version}
                {i === 0 ? " (latest)" : ""} · {signer(v.key_id)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p role="status" className="tt-note mt-3">
        {current ? `Installed in ${selectedOrg.name} · ${current.version}` : `Not installed in ${selectedOrg.name}`}
        {installed ? ". The selected version is the one running." : ""}
      </p>
      <div className="mt-4 flex flex-wrap justify-end gap-2.5">
        <button type="button" className={buttonQuiet} data-autofocus onClick={onClose}>
          Cancel
        </button>
        {!installed && (
          <button type="button" data-lead="" className={buttonPrimary + " inline-flex items-center gap-1.5"} aria-label={`${action} (${title} ${selectedVersion.version})`} onClick={() => setConsent(true)}>
            <TtIcon name={move === "install" ? "download" : "refresh"} size={16} />
            {action}
          </button>
        )}
      </div>
    </Modal>
  );
}
