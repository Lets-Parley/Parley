import { useTheme } from "../lib/ui";
import { TtIcon } from "./TtIcon";

/** The Tabletop theme switch: one ghost icon button showing the theme it switches to. */
export function TtThemeToggle() {
  const { isDark, set } = useTheme();
  const next = isDark ? "light" : "dark";
  return (
    <button type="button" className="tt-btn tt-btn-ghost tt-btn-icon" data-theme-toggle="" data-tip={`Switch to ${next} theme`} aria-label={`Switch to ${next} theme`} onClick={() => set(next)}>
      <TtIcon name={isDark ? "sun" : "moon"} />
    </button>
  );
}
