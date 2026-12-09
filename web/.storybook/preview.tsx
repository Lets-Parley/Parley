import type { Decorator, Preview } from "@storybook/react-vite";
import "@fontsource/instrument-sans/400.css";
import "@fontsource/instrument-sans/600.css";
import "@fontsource/instrument-sans/700.css";
import "@fontsource/jetbrains-mono/400.css";
import "@fontsource/jetbrains-mono/500.css";
import "@fontsource/jetbrains-mono/700.css";
import "@fontsource-variable/geist/index.css";
import "@fontsource-variable/geist-mono/index.css";
import "../src/tokens.css";

// tokens.css keys the palette off <html data-theme>, so the toolbar sets that.
const withTheme: Decorator = (Story, { globals }) => {
  document.documentElement.dataset.theme = globals.theme === "dark" ? "dark" : "light";
  // Paint the canvas with the Tabletop ground (--tt-ground light/dark) without
  // scoping every story: each story still has to bring its own data-world.
  document.body.style.background = globals.theme === "dark" ? "#101216" : "#F3F4F6";
  return <Story />;
};

const preview: Preview = {
  decorators: [withTheme],
  globalTypes: {
    theme: {
      description: "Color theme",
      toolbar: {
        title: "Theme",
        icon: "circlehollow",
        items: [
          { value: "light", title: "Light" },
          { value: "dark", title: "Dark" },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: "light" },
  parameters: { a11y: { test: "error" } },
};

export default preview;
