/// <reference types="vitest/config" />
import { configDefaults } from 'vitest/config';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** Opens the connection to the API while the page's own files load: the first thing every page asks it for is on the critical path. */
function preconnectApi(url: string): Plugin {
  const origin = new URL(url).origin;
  return {
    name: 'preconnect-api',
    transformIndexHtml: () => [{ tag: 'link', attrs: { rel: 'preconnect', href: origin, crossorigin: '' }, injectTo: 'head-prepend' }],
  };
}

export default defineConfig(({ mode }) => ({
  // The same default as src/lib/api.ts.
  plugins: [react(), preconnectApi(loadEnv(mode, process.cwd(), 'VITE_').VITE_API_URL || 'http://localhost:4000')],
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
