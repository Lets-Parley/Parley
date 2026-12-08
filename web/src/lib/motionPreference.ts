import { useSyncExternalStore } from "react";
import { useMediaQuery } from "./ui";

const CALM_KEY = "parley:calm";
const listeners = new Set<() => void>();

function readCalm(): boolean {
  try {
    return localStorage.getItem(CALM_KEY) === "1";
  } catch {
    return false;
  }
}

/** Turn the in-app calm toggle on or off. Persists where storage allows. */
export function setCalm(on: boolean): void {
  try {
    if (on) localStorage.setItem(CALM_KEY, "1");
    else localStorage.removeItem(CALM_KEY);
  } catch {
    // Private mode: calm holds for this session only.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    removeEventListener("storage", listener);
  };
}

/** One answer to "should this move?": reduced when the OS asks or the user chose calm. */
export function useMotionPreference(): { reduced: boolean; calm: boolean; setCalm: (on: boolean) => void } {
  const os = useMediaQuery("(prefers-reduced-motion: reduce)");
  const calm = useSyncExternalStore(subscribe, readCalm, () => false);
  return { reduced: os || calm, calm, setCalm };
}
