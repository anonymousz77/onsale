import type { Services } from './buildApp.js';
import { reconcilePending, STALE_AFTER_SEC } from './checkout/reconciler.js';
import { withRedisLock } from './lib/lock.js';
import { keys } from './lib/redis.js';
import { maybeAutoReset } from './events/autoReset.js';
import type { DrainResult } from './outbox/outbox.js';

/** The lock lapses on its own if a run dies, so a crashed instance never blocks the others. */
const LOCK_TTL_MS = 60_000;
/** Idempotency keys live 24 h; purging them more than hourly buys nothing. */
const PURGE_EVERY_MS = 60 * 60_000;

export interface MaintenanceResult {
  /** False when another instance was already running maintenance. */
  ran: boolean;
  reconciled?: { paid: number; failed: number; unresolved: number };
  purgedKeys?: number;
  /** Demo events put back on sale in this run. */
  autoReset?: string[];
  /** Outbox rows handled in this run (tickets issued and the like). */
  outbox?: DrainResult;
}

/**
 * Background housekeeping, safe to call from anywhere, any number of times:
 *  - settle orders stuck in 'pending' (only when a cheap check finds some), and
 *  - purge expired idempotency keys (at most hourly), and
 *  - in the public demo, put an onsale that has been sold out for a while back on sale.
 *
 * Driven by whether there is work, never by whether there is traffic: on a quiet
 * site a charged order must still be settled. One run at a time across all
 * instances, through a Redis lock that only its owner releases.
 */
export async function runMaintenance(
  s: Pick<
    Services,
    'config' | 'db' | 'redis' | 'holds' | 'room' | 'payments' | 'idempotency' | 'metrics' | 'events' | 'simulator' | 'outbox'
  > &
    Partial<Pick<Services, 'log'>>,
  { signal }: { signal?: AbortSignal } = {},
): Promise<MaintenanceResult> {
  const outcome = await withRedisLock(s.redis, keys.maintenanceLock(), LOCK_TTL_MS, async () => {
    const result: MaintenanceResult = { ran: true };
    const { rows } = await s.db.query<{ stale: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM orders WHERE status = 'pending' AND created_at < now() - make_interval(secs => $1)
       ) AS stale`,
      [STALE_AFTER_SEC],
    );
    if (rows[0]?.stale) result.reconciled = await reconcilePending(s, { signal, log: s.log });
    // One indexed query when there is nothing to do.
    if (!signal?.aborted) result.outbox = await s.outbox.drain();
    if (!signal?.aborted && (await s.redis.set(keys.purgeGate(), '1', 'PX', PURGE_EVERY_MS, 'NX')) === 'OK') {
      result.purgedKeys = await s.idempotency.purgeOlderThan(24);
    }
    if (s.config.DEMO_MODE && !signal?.aborted) {
      result.autoReset = [];
      for (const eventId of await s.events.listOpenEvents()) {
        if (await maybeAutoReset(s, eventId)) result.autoReset.push(eventId);
      }
    }
    return result;
  });
  return outcome.ran ? outcome.result : { ran: false };
}

/** Traffic starts maintenance at most this often, per instance and across instances. */
const TRIGGER_EVERY_MS = 30_000;

/**
 * Returns a function for busy routes to call after responding. It costs nothing most of
 * the time: an in-process check skips the Redis gate (SET NX PX) unless this instance
 * hasn't tried for 30 s, and only the instance that wins the gate runs maintenance, in the
 * background (waitUntil on Vercel) so the response is never delayed.
 */
export function createMaintenanceTrigger(s: Parameters<typeof runMaintenance>[0] & Pick<Services, 'background'>): () => void {
  let nextTryAt = 0;
  return () => {
    const now = Date.now();
    if (now < nextTryAt) return;
    nextTryAt = now + TRIGGER_EVERY_MS;
    s.background(
      (async () => {
        const won = await s.redis.set(keys.maintenanceTrigger(), '1', 'PX', TRIGGER_EVERY_MS, 'NX');
        if (won === 'OK') await runMaintenance(s);
      })(),
    );
  };
}

interface MaintenanceLog {
  info: (obj: object, msg: string) => void;
  error: (obj: object, msg: string) => void;
}

/**
 * Run maintenance on a timer, for long-running Node servers. Never overlaps itself
 * on this instance. Returns a stop function: it stops the timer and tells an in-flight
 * run to stop after the order it is working on, then waits for that.
 */
export function startMaintenance(
  s: Parameters<typeof runMaintenance>[0],
  { intervalMs = 30_000, log }: { intervalMs?: number; log: MaintenanceLog },
): () => Promise<void> {
  let inFlight: Promise<void> | null = null;
  const stopping = new AbortController();
  const timer = setInterval(() => {
    if (inFlight) return;
    inFlight = runMaintenance(s, { signal: stopping.signal })
      .then((r) => {
        if (r.reconciled && (r.reconciled.paid || r.reconciled.failed)) log.info(r.reconciled, 'maintenance settled orders');
      })
      .catch((err: unknown) => log.error({ err }, 'maintenance failed'))
      .finally(() => {
        inFlight = null;
      });
  }, intervalMs);
  return async () => {
    clearInterval(timer);
    stopping.abort();
    await inFlight;
  };
}
