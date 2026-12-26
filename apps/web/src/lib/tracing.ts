import { browserTracingIntegration } from '@sentry/react';

/** Page-load and navigation tracing: its own chunk, loaded only for the visits monitoring.ts chooses to trace. */
export const tracing = () => browserTracingIntegration();
