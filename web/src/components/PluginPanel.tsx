import { useEffect, useRef, useState } from "react";
import { safeDisplayName } from "../lib/displayName";
import type { Envelope } from "../lib/api";
import {
  CrashBreaker,
  createPluginBridge,
  currentScheme,
  currentTokens,
  pluginFramePath,
  PLUGIN_SANDBOX,
  type BridgeFailure,
  type PluginBridge,
} from "../lib/pluginBridge";

export type PluginSlot = "panel" | "room" | "toolbar" | "nav" | "export-menu";

export type PluginPanelProps = {
  name: string;
  display?: string;
  version: string;
  bundle?: string;
  /** What this install was granted. The bridge redacts against it. */
  grants: readonly string[];
  env?: Envelope;
  /** The viewer's own user id, passed to the frame beside its room. */
  selfId?: string;
  onAction: (action: string, payload: unknown) => Promise<unknown>;
  /**
   * True while a host modal is open. The frame is marked `inert` so focus
   * cannot tab underneath the overlay into content the user cannot see — the
   * platform attribute, not a hand-rolled focus trap.
   */
  modalOpen?: boolean;
  /** Nested poker panel vs the session's whole room vs host chrome. */
  slot?: PluginSlot;
  /** Injected in tests; one breaker per plugin in the app. */
  breaker?: CrashBreaker;
};

const breakers = new Map<string, CrashBreaker>();

function breakerFor(name: string): CrashBreaker {
  let b = breakers.get(name);
  if (!b) {
    b = new CrashBreaker();
    breakers.set(name, b);
  }
  return b;
}

export function PluginPanel({
  name,
  display,
  version,
  bundle,
  grants,
  env,
  selfId,
  onAction,
  modalOpen = false,
  slot = "panel",
  breaker,
}: PluginPanelProps) {
  const frame = useRef<HTMLIFrameElement | null>(null);
  const bridge = useRef<PluginBridge | null>(null);
  const [failure, setFailure] = useState<BridgeFailure | null>(null);
  const [attempt, setAttempt] = useState(0);
  const trip = breaker ?? breakerFor(name);
  const tripped = trip.open();
  const label = safeDisplayName(display ?? "").trim() || name;
  const room = slot === "room";
  const frameKey = JSON.stringify([name, version, bundle, grants, attempt]);

  useEffect(() => {
    if (tripped) return;
    const target = frame.current?.contentWindow;
    if (!target) return;
    const b = createPluginBridge({
      target,
      plugin: name,
      grants,
      onAction,
      onFailure: (reason) => {
        setFailure(reason);
        // A handshake that never lands and a plugin that floods the port are
        // both this plugin failing, so both count towards its breaker.
        if (reason === "handshake-timeout" || reason === "flood") trip.crashed();
      },
    });
    bridge.current = b;
    return () => {
      bridge.current = null;
      b.close();
    };
    // A remount is exactly what a retry is, so `attempt` belongs here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frameKey, tripped]);

  // State is pushed from the react-query cache the room already keeps. There
  // is no second websocket, and nothing crosses that redactSession did not
  // build. Chrome with no session (org nav) has nothing to push.
  useEffect(() => {
    if (env) bridge.current?.sendState(env, selfId);
  }, [env, selfId, frameKey]);

  // The host theme can change under a live frame: a pinned theme writes
  // `data-theme`, a theme pack writes the root's inline style, and an unpinned
  // page follows the OS. Each re-sends over the port the frame already holds,
  // so nothing is reloaded and the plugin keeps its state.
  useEffect(() => {
    const resend = () => bridge.current?.sendTokens(currentTokens(), currentScheme());
    const observer = new MutationObserver(resend);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style"] });
    const mql = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;
    mql?.addEventListener("change", resend);
    return () => {
      observer.disconnect();
      mql?.removeEventListener("change", resend);
    };
  }, []);

  function retry() {
    trip.reset();
    setFailure(null);
    setAttempt((n) => n + 1);
  }

  if (slot === "toolbar" && (tripped || failure === "handshake-timeout")) {
    const reason = tripped ? "paused after repeated failures" : "did not start";
    return (
      <section aria-label={ariaLabel(name, slot)} data-plugin-slot={slot} className={chromeClass(slot)}>
        <button type="button" className={frameClass(slot)} aria-label={`Retry ${label}, ${reason}`}
          title={`${label} ${reason}. Try again`} onClick={retry}>
          ↻
        </button>
      </section>
    );
  }

  if (tripped) {
    return (
      <Card title={`${label} is paused after repeated failures`}>
        <p>
          It stopped responding several times in a row, so the panel is not loading it again. Nothing else in
          this room is affected.
        </p>
        <RetryButton onClick={retry} />
      </Card>
    );
  }

  return (
    <section
      aria-label={ariaLabel(name, slot)}
      data-plugin-slot={slot}
      className={room ? undefined : chromeClass(slot)}
    >
      {slot === "panel" && <h2 className="text-sm font-semibold text-(color:--tt-ink-soft)">{name}</h2>}
      {failure === "handshake-timeout" && (
        <Card title={`${label} did not start`}>
          <p>The panel loaded but the plugin never answered. It has not been given any data.</p>
          <RetryButton onClick={retry} />
        </Card>
      )}
      <iframe
        key={frameKey}
        inert={modalOpen}
        ref={frame}
        title={frameTitle(name, slot)}
        src={pluginFramePath(name, version, room, bundle)}
        sandbox={PLUGIN_SANDBOX}
        // referrerPolicy keeps the room URL out of a frame that has no
        // business knowing which room it is in beyond what the bridge tells it.
        referrerPolicy="no-referrer"
        className={`${frameClass(slot)} ${failure === "handshake-timeout" ? "hidden" : ""}`}
        onLoad={() => {
          bridge.current?.handshake();
          bridge.current?.sendTokens(currentTokens(), currentScheme());
          if (env) bridge.current?.sendState(env, selfId);
        }}
      />
    </section>
  );
}

function ariaLabel(name: string, slot: PluginSlot): string {
  if (slot === "room") return `${name} room`;
  if (slot === "panel") return `${name} panel`;
  return `${name} ${slot}`;
}

function frameTitle(name: string, slot: PluginSlot): string {
  if (slot === "panel" || slot === "room") return `${name} plugin panel`;
  return `${name} plugin ${slot}`;
}

function chromeClass(slot: PluginSlot): string {
  if (slot === "panel") return "mt-6 w-full";
  if (slot === "nav") return "mt-3";
  return "shrink-0";
}

/** box-content keeps the border outside, so a 36px button (44px on touch) fits whole. */
function frameClass(slot: PluginSlot): string {
  if (slot === "room") return "min-h-0 h-full w-full";
  if (slot === "toolbar") return "box-content h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11 rounded-(--tt-r-control) border border-(color:--tt-line) bg-(--tt-surface)";
  if (slot === "nav") return "h-24 w-full rounded-(--tt-r-card) border border-(color:--tt-line) bg-(--tt-surface)";
  if (slot === "export-menu") return "box-content h-9 w-28 pointer-coarse:h-11 rounded-(--tt-r-control) border border-(color:--tt-line) bg-(--tt-surface)";
  return "h-64 w-full rounded-(--tt-r-card) border border-(color:--tt-line) bg-(--tt-surface)";
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div role="status" className="mt-2 rounded-(--tt-r-card) border border-(color:--tt-line) bg-(--tt-surface) p-4 text-sm text-(color:--tt-ink-soft)">
      <p className="font-medium text-(color:--tt-ink)">{title}</p>
      {children}
    </div>
  );
}

function RetryButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="tt-btn tt-btn-quiet touch-hit mt-3" onClick={onClick}>
      Try again
    </button>
  );
}
