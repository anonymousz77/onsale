import * as Sentry from '@sentry/react';

/**
 * Error monitoring (Sentry), on only when the build has VITE_SENTRY_DSN. Errors plus a low
 * share of page-load and navigation traces. No trace headers go to the API: its CORS
 * allow-list doesn't include them, and the API samples its own traces.
 */
export function initMonitoring(): void {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: (import.meta.env.VITE_SENTRY_ENVIRONMENT as string | undefined) ?? import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE as string | undefined,
    integrations: [Sentry.browserTracingIntegration()],
    tracesSampleRate: 0.05,
    tracePropagationTargets: [],
    // Nothing buyers type, and none of their tokens.
    dataCollection: { userInfo: false, cookies: false, httpBodies: [] },
  });
}

const reported = new WeakSet<object>();

/** Report an error once (React may render an error screen twice). A no-op when monitoring is off. */
export function reportError(err: unknown): void {
  if (!Sentry.isInitialized()) return;
  if (typeof err === 'object' && err !== null) {
    if (reported.has(err)) return;
    reported.add(err);
  }
  Sentry.captureException(err);
}
