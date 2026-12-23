import { action, type Envelope } from "../lib/api";
import { usePluginPanels } from "../lib/usePluginPanels";
import { PluginPanel } from "./PluginPanel";

export type { Panel } from "../lib/usePluginPanels";

export function PluginPanels({
  env,
  selfId,
  modalOpen = false,
}: {
  env: Envelope;
  /** The viewer's own user id, for a frame in one of its plugin's own rooms. */
  selfId?: string;
  /** True while any host modal is open — every frame is marked inert. */
  modalOpen?: boolean;
}) {
  const nested = usePluginPanels("panel", env);
  if (!nested.length) return null;
  return (
    <>
      {nested.map((p) => (
        <PluginPanel
          key={p.name}
          name={p.name}
          display={p.display}
          version={p.version}
          bundle={p.bundle}
          grants={p.grants}
          env={env}
          selfId={selfId}
          modalOpen={modalOpen}
          // Host-mediated: the plugin proposes, this performs, with the user's
          // own cookie and against the same route the user's own click would
          // hit. The plugin never receives a credential, and the server
          // re-authorizes the call as the user regardless of what the plugin
          // asked for. The header names the plugin as the route so the action
          // is attributable.
          onAction={(name, payload) => action(env.id, name, payload, { "X-Parley-Plugin-Route": p.name })}
        />
      ))}
    </>
  );
}
