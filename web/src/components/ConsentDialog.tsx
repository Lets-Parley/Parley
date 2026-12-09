import { useId, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api, errorText } from "../lib/api";
import type { BundleRef, InstalledPlugin, PluginPreview } from "../lib/plugins";
import { direction, normalizePluginPreview, outcome } from "../lib/plugins";
import { pluginsApi } from "../lib/paths";
import { GrantList } from "./GrantList";
import { Modal, buttonPrimary, buttonQuiet } from "./Modal";
import { TtIcon } from "./TtIcon";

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
  const [ack, setAck] = useState(false);
  // The server describes what it will permit; asking it, rather than reading
  // the manifest here, is what stops this dialog and the guard drifting apart.
  const preview = useQuery({
    queryKey: ["plugin-preview", org, bundle.digest, bundle.key_id],
    queryFn: async () => normalizePluginPreview(await api<PluginPreview>("POST", `${base}/preview`, bundle)),
    retry: false,
    gcTime: 0,
  });
  const p = preview.data;
  const current = installs.find((i) => i.name === p?.name);
  const move0 = p ? direction(p.version, current?.version) : "install";
  // The same version from another bundle, or onto a pin for an unpinned
  // install, is a re-pin: the rollback route moves to any trusted bundle.
  const move =
    move0 === "same" && current && (current.bundle?.digest !== bundle.digest || current.bundle?.key_id !== bundle.key_id)
      ? "repin"
      : move0;
  const install = useMutation({
    // Going back is a rollback on the server too, never an install.
    mutationFn: () =>
      (move === "rollback" || move === "repin") && current
        ? api<InstalledPlugin>("POST", `${base}/${current.id}/rollback`, bundle)
        : api<InstalledPlugin>("POST", base, { ...bundle, grantsAccepted: true }),
    onSuccess: (view) =>
      onDone(
        outcome(
          view,
          move === "rollback" ? "Rolled back." : move === "repin" ? "Re-pinned." : move === "upgrade" ? "Upgraded." : "Installed.",
        ),
      ),
  });
  const title = !p
    ? "Install a plugin"
    : move === "upgrade"
      ? `Upgrade ${p.name} to ${p.version}?`
      : move === "rollback"
        ? `Roll ${p.name} back to ${p.version}?`
        : move === "repin"
          ? `Re-pin ${p.name} ${p.version}?`
          : move === "same"
            ? `${p.name} ${p.version}`
            : `Install ${p.name} ${p.version}?`;
  const action =
    move === "upgrade" ? "Upgrade" : move === "rollback" ? "Roll back" : move === "repin" ? "Re-pin" : "Install";
  return (
    <Modal title={title} onClose={onClose} width="30rem">
      <div data-consent="">
        {preview.isPending && <p className="mt-2 text-sm text-ink-soft">Asking the server what it may do…</p>}
        {preview.error && (
          <p role="alert" className="mt-2 text-[13px] font-bold text-stop">
            {errorText(preview.error)}
          </p>
        )}
        {p && (
          <>
            {p.kinds.length > 0 && (
              <p className="mt-2 text-sm text-ink-soft">Provides: {p.kinds.map((k) => k.display).join(", ")}</p>
            )}
            {p.grants.length === 0 ? (
              <p className="mt-2 text-sm text-ink-soft">
                In <strong className="text-ink">{orgName}</strong>, it asks for no capabilities at all.
              </p>
            ) : (
              <>
                <p className="mt-2 text-sm text-ink-soft">
                  In <strong className="text-ink">{orgName}</strong>, it can
                  {p.upgrade && p.added.length > 0 ? ` (${p.added.length} new)` : ""}:
                </p>
                <GrantList grants={p.grants} added={p.upgrade ? p.added : []} />
              </>
            )}
            {p.upgrade && p.added.length === 0 && (
              <p className="mt-3 text-[13px] text-ink-soft">This version asks for nothing beyond what you have already granted.</p>
            )}
            {p.upgrade && p.removed.length > 0 && (
              <>
                <p className="mt-4 text-[13px] font-bold">Given up:</p>
                <GrantList grants={p.removed} tone="drop" />
              </>
            )}
            {p.upgrade && p.added.length > 0 && current && (
              <p className="mt-3 text-[13px] text-ink-soft">
                Until you accept, {orgName} keeps running {current.version}.
              </p>
            )}
            {move === "same" ? (
              <p className="mt-4 text-sm font-bold text-ink-soft">This version is already running.</p>
            ) : (
              <label htmlFor={ackId} className="mt-4 flex items-start gap-2 text-[13px] text-pretty">
                <input id={ackId} type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                <span>I have read what this plugin will be able to do, and I grant it.</span>
              </label>
            )}
          </>
        )}
        <div className="mt-5 flex flex-wrap justify-end gap-2.5">
          <button type="button" className={buttonQuiet} data-autofocus onClick={onClose}>
            {move === "same" ? "Close" : "Not now"}
          </button>
          {p && move !== "same" && (
            <button
              type="button"
              className={buttonPrimary + " inline-flex items-center gap-1.5"}
              aria-label={move === "repin" ? "Re-pin to this bundle" : `${move === "upgrade" ? "Upgrade to" : move === "rollback" ? "Roll back to" : "Install"} ${p.name} ${p.version}`}
              disabled={!ack || install.isPending}
              onClick={() => install.mutate()}
            >
              <TtIcon name={move === "install" ? "download" : "refresh"} size={16} />
              {action}
            </button>
          )}
        </div>
        {/* Beside the action it answers. */}
        {install.error && (
          <p role="alert" className="mt-3 text-[13px] font-bold text-stop text-pretty">
            {errorText(install.error)}
          </p>
        )}
      </div>
    </Modal>
  );
}
