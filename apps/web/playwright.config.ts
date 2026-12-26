import { randomBytes } from 'node:crypto';
import { defineConfig, devices } from '@playwright/test';

/**
 * The full buyer journey in a real browser, against production builds of the API and web
 * app on a local Postgres and Redis. Its own ports, database and Redis db, so it never
 * touches a dev stack. CI sets E2E_DATABASE_URL and E2E_REDIS_URL to its service containers.
 */
const API_PORT = Number(process.env.E2E_API_PORT ?? 4100);
const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 4173);
export const API_URL = `http://localhost:${API_PORT}`;
// Read by the spec to reset the onsale first; workers inherit this process's environment.
process.env.E2E_ADMIN_TOKEN ??= randomBytes(24).toString('hex');
process.env.E2E_API_URL = API_URL;

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000, // a whole buyer journey with the arena drawn by software WebGL; a throttled laptop needs the room
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  // The same journey at the two sizes the design is drawn for (1440 x 900 and 390 x 844).
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 390, height: 844 } } },
  ],
  webServer: [
    {
      command: 'npm run build -w @onsale/api && bash ../api/scripts/start-e2e-api.sh',
      url: `${API_URL}/health`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: {
        PORT: String(API_PORT),
        CORS_ORIGIN: `http://localhost:${WEB_PORT}`,
        ADMIN_TOKEN: process.env.E2E_ADMIN_TOKEN,
        // Every journey resets the sale first (3 a minute in production) and all traffic comes from this machine,
        // as in the load tests: per-IP limits would only throttle the test itself.
        RATE_LIMIT_ENABLED: 'false',
        DATABASE_URL: process.env.E2E_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5433/onsale_e2e',
        REDIS_URL: process.env.E2E_REDIS_URL ?? 'redis://127.0.0.1:6379/14',
      },
    },
    {
      command: `npx vite build && npx vite preview --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      timeout: 180_000,
      reuseExistingServer: false,
      env: { VITE_API_URL: API_URL },
    },
  ],
});
