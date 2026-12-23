import { KindImage } from "./KindChip";
import { Fragment, useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { ApiError, api, errorText } from "../lib/api";
import type { BundleRef, InstalledPlugin, PluginPreview } from "../lib/plugins";
import { direction, normalizePluginPreview, outcome, trustWarning } from "../lib/plugins";
import { pluginsApi } from "../lib/paths";
import { GrantList } from "./GrantList";
import { Modal, buttonPrimary, buttonQuiet } from "./Modal";
import { TtIcon } from "./TtIcon";

/** Why the server would not describe the plugin, in words an admin can act on. */
function previewProblem(e: unknown): string {
  const why =
    e instanceof ApiError && e.status >= 500
      ? "The server had a problem checking it."
      : e instanceof ApiError && e.status === 403
        ? "Only an org admin can install plugins here."
        : e instanceof ApiError && e.status === 404
          ? "This bundle is no longer in the catalog."
          : errorText(e);
  return `Couldn't check what this plugin may do. ${why} Nothing was installed.`;
}

/**
 * The one install and upgrade consent, scoped to one org. Every capability
 * sentence is the server's preview (internal/plugin/describe.go), never
 * written here. Approving is never the default: focus starts on "Not now",
 * the action waits on the checkbox, and the install carries `grantsAccepted`.
 */
export function ConsentDialog({
  org,
  orgName = org,
  bundle,
  installs,
  onDone,
  onClose,
}: {
  org: string;
  orgName?: string;
  bundle: BundleRef;
  /** What this org already runs, to tell an install from an upgrade. */
  installs: InstalledPlugin[];
  onDone: (said: string) => void;
  onClose: () => void;
}) {
  const ackId = useId();
  const base = pluginsApi(org);
  // The tick belongs to the exact preview and org it was given against: a
  // refetch that changes what is asked for, or another org, unticks it.
  const [ackFor, setAckFor] = useState<string | null>(null);
  // The server describes what it will permit; asking it, rather than reading
  // the manifest here, is what stops this dialog and the guard drifting apart.
  const preview = useQuery({
    queryKey: ["plugin-preview", org, bundle.digest, bundle.key_id],
    queryFn: async () => normalizePluginPreview(await api<PluginPreview>("POST", `${base}/preview`, bundle)),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const p = preview.data;
  const grantKey = (g: { capability: string; scope: string }) => `${g.capability}:${g.scope}`;
  const isNew = new Set((p?.upgrade ? p.added : []).map(grantKey));
  const kept = p ? p.grants.filter((g) => !isNew.has(grantKey(g))) : [];
  const current = installs.find((i) => i.name === p?.name);
  const move0 = p ? direction(p.version, current?.version) : "install";
  // The same version from another bundle, or onto a pin for an unpinned
  // install, is a re-pin: the rollback route moves to any trusted bundle.
  const move =
    move0 === "same" && current && (current.bundle?.digest !== bundle.digest || current.bundle?.key_id !== bundle.key_id)
      ? "switch"
      : move0;
  // The tick is for this org, this preview and this move: a refetch that turns
  // an install into an upgrade or a rollback unticks it too.
  const warning = trustWarning(current?.bundle, bundle);
  const seen = p ? `${org}\n${move}\n${warning}\n${JSON.stringify(p)}` : null;
  const ack = seen !== null && ackFor === seen;
  const install = useMutation({
    // Going back is a rollback on the server too, never an install.
    mutationFn: () =>
      (move === "rollback" || move === "switch") && current
        ? api<InstalledPlugin>("POST", `${base}/${current.id}/rollback`, bundle)
        : api<InstalledPlugin>("POST", base, { ...bundle, grantsAccepted: true }),
    onSuccess: (view) =>
      onDone(
        outcome(
          view,
          move === "rollback" ? "Rolled back." : move === "switch" ? "Switched bundle." : move === "upgrade" ? "Upgraded." : "Installed.",
        ),
      ),
  });
  // The dialog names the plugin by its id: a display name is the author's text and is not unique.
  const title = !p
    ? "Install a plugin"
    : move === "upgrade"
      ? `Upgrade ${p.name} to ${p.version}?`
      : move === "rollback"
        ? `Roll ${p.name} back to ${p.version}?`
        : move === "switch"
          ? `Switch ${p.name} ${p.version} to this bundle?`
          : move === "same"
            ? `${p.name} ${p.version}`
            : `Install ${p.name} ${p.version}?`;
  const action =
    move === "upgrade" ? "Upgrade" : move === "rollback" ? "Roll back" : move === "switch" ? "Switch bundle" : "Install";
  return (
    <Modal title={title} onClose={onClose} width="30rem">
      <div data-consent="">
        {preview.isPending && <p className="tt-sub mt-2">Asking the server what it may do…</p>}
        {preview.error && (
          <p key={preview.errorUpdateCount} role="alert" className="tt-alert mt-2 text-pretty">
            {previewProblem(preview.error)}
          </p>
        )}
        {p && (
          <>
            {p.kinds.length > 0 && (
              <p className="tt-sub mt-2">
                Provides: {p.kinds.map((k, i) => (
                  <Fragment key={k.kind}>{i > 0 && ", "}<KindImage png={k.icon_png} />{k.display}</Fragment>
                ))}
              </p>
            )}
            {p.grants.length === 0 ? (
              <p className="tt-sub mt-2">
                In <strong>{orgName}</strong>, it asks for no capabilities at all.
              </p>
            ) : p.upgrade ? (
              <>
                <p className="tt-sub mt-2">
                  In <strong>{orgName}</strong>:
                </p>
                {p.added.length > 0 ? (
                  <>
                    <h3 className="tt-gh"><TtIcon name="plus" size={16} />New in {p.version} · {p.added.length}</h3>
                    <GrantList grants={p.added} tone="add" />
                  </>
                ) : (
                  <p className="tt-sub mt-2">This version asks for nothing beyond what you have already granted.</p>
                )}
                {kept.length > 0 && (
                  <>
                    <h3 className="tt-gh"><TtIcon name="check" size={16} />Already granted · {kept.length}</h3>
                    <GrantList grants={kept} tone="kept" />
                  </>
                )}
              </>
            ) : (
              <>
                <p className="tt-sub mt-2">
                  In <strong>{orgName}</strong>, it can:
                </p>
                <GrantList grants={p.grants} />
              </>
            )}
            {p.upgrade && p.removed.length > 0 && (
              <>
                <h3 className="tt-gh">Given up</h3>
                <GrantList grants={p.removed} tone="drop" />
              </>
            )}
            {p.upgrade && p.added.length > 0 && current && (
              <p className="tt-sub mt-3">
                Until you accept, {orgName} keeps running {current.version}.
              </p>
            )}
            {warning && <p role="alert" className="tt-alert mt-3">{warning}</p>}
            {move === "same" ? (
              <p className="tt-sub mt-4">This version is already running.</p>
            ) : (
              <label htmlFor={ackId} className="tt-field mt-4 flex-row! items-start gap-2 text-pretty">
                <input id={ackId} type="checkbox" className="tt-check" checked={ack} onChange={(e) => setAckFor(e.target.checked ? seen : null)} />
                <span>I have read what this plugin will be able to do, and I grant it.</span>
              </label>
            )}
          </>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button type="button" className={buttonQuiet} data-autofocus onClick={onClose}>
            {!p || move === "same" ? "Close" : "Not now"}
          </button>
          {/* A failed preview leads with asking again. */}
          {preview.error && !preview.isFetching && (
            <button type="button" data-lead="" className={buttonPrimary} onClick={() => void preview.refetch()}>
              Try again
            </button>
          )}
          {/* While the preview loads, the primary already holds the lead, waiting disabled. */}
          {(preview.isPending || (p && move !== "same")) && (
            <button
              type="button"
              data-lead=""
              className={buttonPrimary + " inline-flex items-center gap-1.5"}
              aria-label={!p ? undefined : move === "switch" ? `Switch ${p.name} ${p.version} to this bundle` : `${move === "upgrade" ? "Upgrade to" : move === "rollback" ? "Roll back to" : "Install"} ${p.name} ${p.version}`}
              disabled={!p || !ack || install.isPending}
              onClick={() => install.mutate()}
            >
              <TtIcon name={move === "install" ? "download" : "refresh"} size={16} />
              {action}
            </button>
          )}
        </div>
        {/* Beside the action it answers. */}
        {install.error && (
          <p role="alert" className="tt-alert mt-3 text-pretty">
            {errorText(install.error)}
          </p>
        )}
      </div>
    </Modal>
  );
}
