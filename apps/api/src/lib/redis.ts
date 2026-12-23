import { Redis } from 'ioredis';

/**
 * Every key for one event shares the `{eventId}` hash tag, so all keys touched
 * by a single Lua script live in the same Redis Cluster slot. That keeps the
 * scripts valid on clustered/managed Redis (e.g. Upstash, ElastiCache cluster mode).
 */
export const keys = {
  /** Gate for settling one order from a lookup: at most one attempt per 10 s. */
  orderSettle: (orderId: string) => `order:{${orderId}}:settle`,
  waiting: (e: string) => `q:{${e}}:waiting`,
  lastAdmitAt: (e: string) => `q:{${e}}:lastAdmitAt`,
  /** The running crowd: "<runId> <bots left>". Under q:{e}: so a reset clears it. */
  crowd: (e: string) => `q:{${e}}:crowd`,
  active: (e: string) => `q:{${e}}:active`,
  stats: (e: string) => `q:{${e}}:stats`,
  claimed: (e: string) => `q:{${e}}:claimed`,
  heartbeat: (e: string, session: string) => `hb:{${e}}:${session}`,
  hold: (e: string, seatId: string) => `hold:{${e}}:${seatId}`,
  sessionHolds: (e: string, session: string) => `holds:{${e}}:${session}`,
  sold: (e: string) => `sold:{${e}}`,
  soldLoaded: (e: string) => `sold:{${e}}:loaded`,
  maintenanceLock: () => 'lock:maintenance',
  purgeGate: () => 'maint:purge',
  /** Set when traffic last kicked off maintenance; at most one trigger per 30 s across instances. */
  maintenanceTrigger: () => 'maint:trigger',
  simulatorCooldown: () => 'sim:{gate}:cooldown',
  simulatorRuns: (day: string) => `sim:{gate}:runs:${day}`,
};

/**
 * TLS for rediss:// URLs, and for Upstash hosts even when pasted as redis://
 * (Upstash only accepts TLS connections).
 */
export function redisTls(url: string): object | undefined {
  if (url.startsWith('rediss://')) return {};
  try {
    return new URL(url).hostname.endsWith('.upstash.io') ? {} : undefined;
  } catch {
    return undefined;
  }
}

export interface RedisTimeouts {
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
}

export function createRedis(url: string, timeouts: RedisTimeouts = {}): Redis {
  return new Redis(url, {
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
    commandTimeout: timeouts.commandTimeoutMs ?? 2_000,
    connectTimeout: timeouts.connectTimeoutMs ?? 5_000,
    tls: redisTls(url),
  });
}

export type { Redis };
