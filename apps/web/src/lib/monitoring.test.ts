import { afterEach, describe, expect, it, vi } from 'vitest';

const sentry = vi.hoisted(() => ({
  init: vi.fn(),
  addIntegration: vi.fn(),
  browserTracingIntegration: vi.fn(() => ({ name: 'BrowserTracing' })),
  isInitialized: vi.fn(() => true),
  captureException: vi.fn(),
}));
vi.mock('@sentry/react', () => sentry);

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('initMonitoring', () => {
  it('stays off without a DSN', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', '');
    const { initMonitoring } = await import('./monitoring');
    await initMonitoring(() => 0);
    expect(sentry.init).not.toHaveBeenCalled();
  });

  it('reports errors only for most visits, without loading or starting any tracing', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@o1.ingest.us.sentry.io/1');
    const { initMonitoring, TRACED_SHARE } = await import('./monitoring');
    await initMonitoring(() => TRACED_SHARE);
    expect(sentry.init).toHaveBeenCalledOnce();
    expect(sentry.init.mock.calls[0]![0]).toMatchObject({ tracesSampleRate: 0 });
    expect(sentry.init.mock.calls[0]![0].integrations ?? []).toHaveLength(0);
    expect(sentry.addIntegration).not.toHaveBeenCalled();
    expect(sentry.browserTracingIntegration).not.toHaveBeenCalled();
  });

  it('traces the chosen share of visits in full, loading the tracing code only for them', async () => {
    vi.stubEnv('VITE_SENTRY_DSN', 'https://key@o1.ingest.us.sentry.io/1');
    const { initMonitoring, TRACED_SHARE } = await import('./monitoring');
    expect(TRACED_SHARE).toBe(0.05);
    await initMonitoring(() => TRACED_SHARE / 2);
    expect(sentry.init.mock.calls[0]![0]).toMatchObject({ tracesSampleRate: 1, tracePropagationTargets: [] });
    expect(sentry.addIntegration).toHaveBeenCalledWith({ name: 'BrowserTracing' });
  });
});
