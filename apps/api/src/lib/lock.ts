import { evalScript } from './redis.js';
import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';

// Delete the lock only if this caller still owns it (its token is the value).
const RELEASE_LUA = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0`;

/**
 * Run `fn` while holding a Redis lock (`SET key token NX PX ttl`), so only one
 * instance does it at a time. Returns `{ ran: false }` without waiting if another
 * instance holds the lock. Only the owner's token can release it; if `fn` outlives
 * `ttlMs` the lock lapses on its own rather than blocking forever.
 *
 * A Redis lock rather than a Postgres session advisory lock: advisory locks are tied
 * to one server connection, which a transaction-mode pooler (PgBouncer, Supavisor on
 * port 6543) does not keep between statements.
 */
export async function withRedisLock<T>(
  redis: Redis,
  key: string,
  ttlMs: number,
  fn: () => Promise<T>,
): Promise<{ ran: true; result: T } | { ran: false }> {
  const token = randomBytes(16).toString('hex');
  const acquired = await redis.set(key, token, 'PX', ttlMs, 'NX');
  if (acquired !== 'OK') return { ran: false };
  try {
    return { ran: true, result: await fn() };
  } finally {
    await evalScript(redis, RELEASE_LUA, 1, key, token).catch(() => undefined);
  }
}
