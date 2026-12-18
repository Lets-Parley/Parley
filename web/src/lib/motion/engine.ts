/**
 * The Planck throw engine, in its own chunk, loaded once by one dynamic import. A failed load resolves null,
 * is logged once, and every disc is then shown still. Tests and stories await it to start with it in place.
 */
type Engine = typeof import("./throw");
export const throwEngine: { mod: Engine | null; failed: boolean } = { mod: null, failed: false };
let load: Promise<Engine | null> | null = null;

export function loadThrowEngine() {
  return (load ??= import("./throw").then(
    (m) => (throwEngine.mod = m),
    (e: unknown) => {
      throwEngine.failed = true;
      console.warn("Throw engine failed to load; showing reactions still.", e);
      return null;
    },
  ));
}
