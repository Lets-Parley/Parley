import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import app from './vite.config.ts'

// The playable demo: its own page, never part of the app's build. Everything goes
// into a demo/ folder because site.yml publishes it at /demo/ on the docs site.
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'demo-theme',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'demo/theme.js', source: readFileSync(new URL('./demo/theme.js', import.meta.url)) })
      },
    },
  ],
  publicDir: false,
  build: {
    outDir: 'dist-demo',
    assetsDir: 'demo/assets',
    assetsInlineLimit: app.build?.assetsInlineLimit,
    license: { fileName: 'demo/third-party-notices/javascript-licenses.md' },
    // The polyfill fetches chunks, which the page's policy blocks.
    modulePreload: { polyfill: false },
    rollupOptions: { input: 'demo/index.html' },
  },
})
