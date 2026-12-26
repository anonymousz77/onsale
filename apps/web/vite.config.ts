/// <reference types="vitest/config" />
import { configDefaults } from 'vitest/config';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { criticalTags, type BundleLike } from './criticalPath.ts';
import { EVENT_SLUG } from './src/lib/slug.ts';

/** The two faces the first screen draws: the display face (the wordmark and headings) and the text face, Latin only. */
const FIRST_SCREEN_FONTS = ['dela-gothic-one-latin-400-normal', 'atkinson-hyperlegible-next-latin-wght-normal'];

/** Starts the first page's critical requests from the HTML: see criticalPath.ts. */
function criticalPath(apiUrl: string): Plugin {
  return {
    name: 'critical-path',
    // After the bundle is written, so a build can name the landing page's chunks.
    transformIndexHtml: { order: 'post', handler: (_html, ctx) => criticalTags(apiUrl, EVENT_SLUG, ctx.bundle as BundleLike | undefined, 'src/pages/LandingPage.tsx', ['src/pages/QueuePage.tsx', 'src/pages/SeatsPage.tsx'], FIRST_SCREEN_FONTS) },
  };
}

export default defineConfig(({ mode }) => ({
  // The same default as src/lib/api.ts.
  plugins: [react(), criticalPath(loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL || 'http://localhost:4000')],
  server: { port: 5173 },
  // Public source maps (the code is open source), so error reports show real file names and lines.
  build: { sourcemap: true },
  // e2e/ is Playwright's (npm run e2e), not Vitest's.
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/test-setup.ts'],
    exclude: [...configDefaults.exclude, 'e2e/**'],
  },
}));
