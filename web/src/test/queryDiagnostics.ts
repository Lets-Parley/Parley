import { afterEach, beforeEach, vi } from "vitest";

/**
 * Records missing query responses while keeping all console reporting on.
 * A test-local vi.spyOn(console, "error").mockImplementation replaces this
 * spy, so that test bypasses the guard.
 */
export function captureUndefinedQueries(report = console.error) {
  const diagnostics: string[] = [];
  const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    const message = args[0];
    if (typeof message === "string" && message.startsWith("Query data cannot be undefined.")) {
      diagnostics.push(message);
    }
    report(...args);
  });
  return () => {
    spy.mockRestore();
    if (diagnostics.length) throw new Error(diagnostics.join("\n"));
  };
}

export function guardUndefinedQueries() {
  let finish: ReturnType<typeof captureUndefinedQueries>;
  beforeEach(() => { finish = captureUndefinedQueries(); });
  afterEach(() => finish());
}
