/**
 * The Planck throw engine, in its own chunk, loaded once by one dynamic import. A failed load resolves null,
 * is logged once, and every disc is then shown still until a later mount retries. Tests and stories await it to start with it in place.
 */
type Engine = typeof import("./throw");
/** `settledAt`: when the last load ended, either way; a reaction that waited on it ages from then. */
export const throwEngine: { mod: Engine | null; failed: boolean; settledAt: number } = { mod: null, failed: false, settledAt: 0 };
let load: Promise<Engine | null> | null = null;

export function loadThrowEngine() {
  return (load ??= import("./throw").then(
    (m) => {
      throwEngine.settledAt = Date.now();
      throwEngine.failed = false;
      return (throwEngine.mod = m);
    },
    (e: unknown) => {
      throwEngine.settledAt = Date.now();
      throwEngine.failed = true;
      // A transient chunk failure: the next room to mount tries again.
      load = null;
      console.warn("Throw engine failed to load; showing reactions still.", e);
      return null;
    },
  ));
}
