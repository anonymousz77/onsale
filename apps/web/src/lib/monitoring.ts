import * as Sentry from '@sentry/react';

/** The share of visits traced (page load and navigations). The rest report errors only. */
export const TRACED_SHARE = 0.05;

/**
 * Error monitoring (Sentry), on only when the build has VITE_SENTRY_DSN. Errors from every visit, and full traces from
 * one visit in twenty. The choice is made here, per visit, so the other nineteen never load or start the tracing code,
 * which instruments every request, paint and interaction and costs a phone over a second of processor time. No trace
 * headers go to the API: its CORS allow-list doesn't include them, and the API samples its own traces.
 */
export async function initMonitoring(random: () => number = Math.random): Promise<void> {
  const dsn = import.meta.env.VITE_SENTRY_DSN as string | undefined;
  if (!dsn) return;
  const traced = random() < TRACED_SHARE;
  Sentry.init({
    dsn,
    environment: (import.meta.env.VITE_SENTRY_ENVIRONMENT as string | undefined) ?? import.meta.env.MODE,
    release: import.meta.env.VITE_SENTRY_RELEASE as string | undefined,
    tracesSampleRate: traced ? 1 : 0,
    tracePropagationTargets: [],
    // Nothing buyers type, and none of their tokens.
    dataCollection: { userInfo: false, cookies: false, httpBodies: [] },
  });
  if (traced) Sentry.addIntegration((await import('./tracing')).tracing());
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
