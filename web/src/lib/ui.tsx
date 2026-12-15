import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { CloseIcon } from "../components/Modal";

/** Titles the tab for the route, and puts back what was there when it unmounts. */
export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const previous = document.title;
    document.title = title;
    return () => {
      document.title = previous;
    };
  }, [title]);
}

/* ---------------------------------------------------------------- theme --- */

type Theme = "system" | "light" | "dark";
const THEME_KEY = "parley:theme";
const THEME_EVENT = "parley:theme";

function readTheme(): Theme {
  const v = localStorage.getItem(THEME_KEY);
  return v === "light" || v === "dark" ? v : "system";
}

// Three states, and the control cycles through all of them: a two-state toggle
// made "system" a door you could only walk out of once.
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return readTheme();
    } catch {
      return "system";
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try {
      if (theme === "system") localStorage.removeItem(THEME_KEY);
      else localStorage.setItem(THEME_KEY, theme);
    } catch {
      // Private mode: the theme just doesn't persist.
    }
  }, [theme]);

  // Every control on screen shows the one theme: a pick in the profile dialog
  // must not leave the top bar's toggle pointing at the old one.
  useEffect(() => {
    const follow = (e: Event) => setTheme((e as CustomEvent<Theme>).detail);
    window.addEventListener(THEME_EVENT, follow);
    return () => window.removeEventListener(THEME_EVENT, follow);
  }, []);

  // Subscribed, so "system" re-renders when the OS flips.
  const prefersDark = useMediaQuery("(prefers-color-scheme: dark)");
  const isDark = theme === "dark" || (theme === "system" && prefersDark);

  // Only a pick is announced. A newly mounted hook announcing what it read
  // would reset every other control to "system" when storage throws.
  const set = (next: Theme) => {
    setTheme(next);
    if (next !== theme) window.dispatchEvent(new CustomEvent(THEME_EVENT, { detail: next }));
  };
  // Every switch cycles system, then the theme the device is not on, then the
  // one it is: the first click from system always changes what you see.
  const away: Theme = prefersDark ? "light" : "dark";
  const next: Theme = theme === "system" ? away : theme === away ? (prefersDark ? "dark" : "light") : "system";
  return { theme, isDark, next, cycle: () => set(next), set };
}

/* ----------------------------------------------------------------- media --- */

/**
 * Live answer to a media query. The shell needs this in JS, not only in CSS:
 * a rail that is merely display:none still traps a focus ring, and a <dialog>
 * that is merely display:none still holds the page inert.
 */
export function useMediaQuery(query: string): boolean {
  const mql = useMemo(
    () => (typeof matchMedia === "function" ? matchMedia(query) : null),
    [query],
  );
  return useSyncExternalStore(
    useCallback(
      (notify: () => void) => {
        mql?.addEventListener("change", notify);
        return () => mql?.removeEventListener("change", notify);
      },
      [mql],
    ),
    () => mql?.matches ?? false,
    () => false,
  );
}

/* ---------------------------------------------------------------- toast --- */

/** `fallback` is text the toast could not put on the clipboard: it is shown
 *  selectable and stays until dismissed or replaced. */
const ToastCtx = createContext<(msg: string, fallback?: string) => void>(() => {});
type Toast = { msg: string; fallback?: string; world?: string };

export function useToast() {
  return useContext(ToastCtx);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const say = useCallback((msg: string, fallback?: string) => {
    clearTimeout(timer.current);
    // The region lives above every page, so it takes the Tabletop look only
    // while a migrated page is on screen.
    const world = document.querySelector('[data-world="tabletop"]:not([data-toast])') ? "tabletop" : undefined;
    if (!msg && !fallback) {
      setToast(null);
      return;
    }
    setToast({ msg, fallback, world });
    if (!fallback) timer.current = window.setTimeout(() => setToast(null), 3400);
  }, []);

  useEffect(() => () => clearTimeout(timer.current), []);

  const ctx = useMemo(() => say, [say]);

  return (
    <ToastCtx.Provider value={ctx}>
      {children}
      {/* The live region is always mounted and only its words change: some
          screen readers never announce a region that appears together with
          its first message, because they only watch regions that already
          exist. Empty, it has no box and nothing to see. */}
      <div role="status" aria-live="polite" data-toast="" data-world={toast?.world}>
        {toast && (
          <div
            className={
              "fixed left-1/2 z-[70] w-max max-w-[calc(100vw-32px)] rounded-full border border-[var(--tt-line,var(--color-line))] bg-[var(--tt-raised,var(--color-surface-hi))] px-6 py-3 text-sm font-bold shadow-lift" +
              (toast.fallback ? " flex items-center gap-2.5" : "")
            }
            style={{
              bottom: "calc(1.5rem + var(--safe-bottom))",
              transform: "translate(-50%,0)",
              animation: "toast-up 220ms var(--ease-spring)",
            }}
          >
            <span className="min-w-0">{toast.msg}</span>
            {toast.fallback && (
              <>
                <code className="select-all whitespace-nowrap font-mono">{toast.fallback}</code>
                <button
                  type="button"
                  onClick={() => setToast(null)}
                  aria-label="Dismiss"
                  className="tt-btn tt-btn-ghost tt-btn-icon touch-hit -my-3 inline-flex items-center justify-center text-[var(--tt-ink-mute,var(--color-ink-faint))] hover:text-[var(--tt-ink,var(--color-ink))]"
                >
                  <CloseIcon />
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </ToastCtx.Provider>
  );
}

/**
 * Copy to the clipboard and say so — honestly. A clipboard write rejects on an
 * insecure origin or a denied permission, and a success toast over a failed
 * copy sends people off to paste nothing. A caller with somewhere better to put
 * the bad news passes onError; otherwise it arrives as a toast too.
 */
export function useCopy() {
  const say = useToast();
  return useCallback(
    async (text: string, done: string, onError?: (msg: string) => void) => {
      try {
        await navigator.clipboard.writeText(text);
        say(done);
        return true;
      } catch {
        const msg = "Could not copy — copy it by hand.";
        if (onError) onError(msg);
        else say(msg, text);
        return false;
      }
    },
    [say],
  );
}

/* ------------------------------------------------------------- countdown -- */

// Ticks a second-resolution countdown locally so the grace period visibly
// drains between WebSocket frames instead of jumping when one lands.
export function useCountdown(from: number | null): number | null {
  const [left, setLeft] = useState(from);
  useEffect(() => setLeft(from), [from]);
  useEffect(() => {
    if (left === null || left <= 0) return;
    const t = window.setTimeout(() => setLeft((n) => (n === null ? null : Math.max(0, n - 1))), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return left;
}
