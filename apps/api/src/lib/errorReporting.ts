import * as Sentry from '@sentry/node';
import type { Background } from './background.js';

/** Send an unexpected failure to error monitoring. Never throws, never blocks a response. */
export type ReportError = (err: unknown, context?: Record<string, unknown>) => void;

/**
 * Reports to Sentry when it was started (src/instrument.ts, only with SENTRY_DSN set) and
 * does nothing otherwise, so tests and local runs send nothing. The flush runs in the
 * background: on Vercel a suspended function would otherwise drop the event.
 */
export function sentryReporter(background: Background): ReportError {
  return (err, context) => {
    if (!Sentry.isInitialized()) return;
    Sentry.captureException(err, context ? { extra: context } : undefined);
    background(Sentry.flush(2000));
  };
}
