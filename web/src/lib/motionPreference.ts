import { useEffect, useSyncExternalStore } from "react";
import { useMediaQuery } from "./ui";

const CALM_KEY = "parley:calm";
const listeners = new Set<() => void>();
// Set only when storage refused a write, so calm still holds for this session.
let sessionCalm: boolean | null = null;
// Mounted hooks holding `<html class="reduce">`; the last one out removes it.
let mirrors = 0;

function readCalm(): boolean {
  if (sessionCalm !== null) return sessionCalm;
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
    sessionCalm = null;
  } catch {
    sessionCalm = on;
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

/**
 * `reduced`: the OS asks for reduced motion. Gate view-level animation on it.
 * `calm`: reduced, or the in-app calm toggle. Gate celebrations on it.
 * Mirrors `reduced` onto `<html class="reduce">` for CSS and non-React code.
 */
export function useMotionPreference(): { reduced: boolean; calm: boolean; setCalm: (on: boolean) => void } {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const toggle = useSyncExternalStore(subscribe, readCalm, () => false);
  useEffect(() => {
    mirrors++;
    document.documentElement.classList.toggle("reduce", reduced);
    return () => {
      if (--mirrors === 0) document.documentElement.classList.remove("reduce");
    };
  }, [reduced]);
  return { reduced, calm: reduced || toggle, setCalm };
}
