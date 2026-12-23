import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { storybookTest } from "@storybook/addon-vitest/vitest-plugin";
import { playwright } from "@vitest/browser-playwright";

// Story a11y/interaction tests in a real browser; the jsdom unit suite stays
// on vite.config.ts. Every story runs once per theme (axe included); the
// preview reads STORYBOOK_TEST_THEME for its starting theme. Run: npm run test:stories
export default defineConfig({
  plugins: [react(), tailwindcss()],
  test: {
    projects: ["light", "dark"].map((theme) => ({
      extends: true,
      plugins: [storybookTest({ configDir: ".storybook" })],
      define: { STORYBOOK_TEST_THEME: JSON.stringify(theme) },
      test: {
        name: `storybook-${theme}`,
        browser: {
          enabled: true,
          headless: true,
          provider: playwright(),
          instances: [{ browser: "chromium" as const }],
        },
      },
    })),
  },
});
