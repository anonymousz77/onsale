// Loaded before anything else (first import of server.ts), so Sentry sees the whole boot.
// Without SENTRY_DSN it does nothing: tests, CI and local runs send no events.
import * as Sentry from '@sentry/node';
import { loadEnvFiles } from './lib/loadEnv.js';

loadEnvFiles();

const dsn = process.env.SENTRY_DSN;
if (dsn) {
  const rate = Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? '0.05');
  Sentry.init({
    dsn,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? 'development',
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    // Low on purpose: enough to see slow routes without spending the free quota.
    tracesSampleRate: Number.isFinite(rate) ? Math.min(Math.max(rate, 0), 1) : 0.05,
    // Never send what buyers type (passwords, emails) or their tokens.
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpBodies: [],
      httpHeaders: { request: { allow: ['user-agent', 'content-type', 'x-vercel-id'] }, response: false },
    },
  });
}
