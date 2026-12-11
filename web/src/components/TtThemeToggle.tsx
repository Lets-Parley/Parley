import { useTheme } from "../lib/ui";
import { TtIcon } from "./TtIcon";

const NEXT_THEME = { system: "light", light: "dark", dark: "system" } as const;
const ICON = { system: "monitor", light: "sun", dark: "moon" } as const;

/**
 * The Tabletop theme switch: one ghost icon button showing the theme it
 * switches to. It cycles system, light, dark, so "follow my device" is never
 * a door you can only walk out of.
 */
export function TtThemeToggle() {
  const { theme, cycle } = useTheme();
  const next = NEXT_THEME[theme];
  return (
    <button
      type="button"
      className="tt-btn tt-btn-ghost tt-btn-icon"
      data-theme-toggle=""
      data-tip={`Switch to ${next} theme`}
      aria-label={`Theme: ${theme}. Switch to ${next} theme`}
      onClick={cycle}
    >
      <TtIcon name={ICON[next]} />
    </button>
  );
}
