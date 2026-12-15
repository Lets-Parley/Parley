import { useMediaQuery, useTheme } from "../lib/ui";
import { TtIcon } from "./TtIcon";

const ICON = { system: "monitor", light: "sun", dark: "moon" } as const;

/**
 * The Tabletop theme switch: one ghost icon button showing the theme in use,
 * the same way Profile's control does. It cycles system, then the theme your
 * device is not on, then the one it is, so the first click always changes
 * what you see and "follow my device" is never a door you can only walk out of.
 */
export function TtThemeToggle() {
  const { theme, set } = useTheme();
  const osDark = useMediaQuery("(prefers-color-scheme: dark)");
  const away = osDark ? "light" : "dark";
  const next = theme === "system" ? away : theme === away ? (osDark ? "dark" : "light") : "system";
  return (
    <button
      type="button"
      className="tt-btn tt-btn-ghost tt-btn-icon"
      data-theme-toggle=""
      data-tip={`Theme: ${theme}. Switch to ${next}`}
      aria-label={`Theme: ${theme}. Switch to ${next} theme`}
      onClick={() => set(next)}
    >
      <TtIcon name={ICON[theme]} />
    </button>
  );
}
