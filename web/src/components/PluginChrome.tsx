import { action, type Envelope } from "../lib/api";
import { PluginPanel, type PluginSlot } from "./PluginPanel";
import { usePluginPanels } from "../lib/usePluginPanels";

/**
 * Plugin UI in host chrome — toolbar, space/org nav, or the export cluster.
 *
 * Same iframe and MessageChannel as a nested panel. The list is the room's
 * when a session envelope is in hand, and the org's nav list otherwise; a
 * plugin that did not declare this slot is not in that list.
 */
export function PluginChrome({
  slot,
  env,
  selfId,
  orgSlug,
  modalOpen = false,
}: {
  slot: Exclude<PluginSlot, "room">;
  env?: Envelope;
  /** The viewer's own user id, for a frame in one of its plugin's own rooms. */
  selfId?: string;
  orgSlug?: string;
  modalOpen?: boolean;
}) {
  const items = usePluginPanels(slot, env, orgSlug);
  if (!items.length) return null;
  return (
    <>
      {items.map((p) => (
        <PluginPanel
          key={p.name}
          slot={slot}
          name={p.name}
          display={p.display}
          version={p.version}
          bundle={p.bundle}
          grants={p.grants}
          env={env}
          selfId={selfId}
          modalOpen={modalOpen}
          onAction={
            env
              ? (name, payload) =>
                  action(env.id, name, payload, { "X-Parley-Plugin-Route": p.name })
              : async () => undefined
          }
        />
      ))}
    </>
  );
}
