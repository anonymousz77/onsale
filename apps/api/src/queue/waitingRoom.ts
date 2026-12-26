import { etaSeconds } from './eta.js';
import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import { keys, evalScript } from '../lib/redis.js';

/**
 * Virtual waiting room.
 *
 * Model: a FIFO queue (sorted set scored by join time) feeds a bounded
 * "active" set, admitting `rate` sessions per second and never more than
 * `maxActive` concurrent shoppers. Admission is what protects the seat-hold and
 * payment paths from a thundering herd; those paths can then be sized for
 * `maxActive`, not for total demand.
 *
 * Admission is request-driven (ADR 0005): queue joins and polls call `admit()`,
 * and the script itself decides whether a tick is due. No leader, no loop.
 */

// Admit atomically: expire stale active sessions, compute free capacity, then pop
// from the head of the queue. Sessions whose heartbeat has lapsed (tab closed, phone
// locked, gave up) are dropped instead of admitted, so ghosts never take a slot.
// Admitted sessions get a short *claim* window; it becomes the full access window
// only once the buyer actually polls and picks up their pass. Admission also clears
// any earlier claim, so a buyer who left and rejoined gets a fresh claim, not a stale one.
//
// Ticks: the script admits only when at least one tick has passed since the last batch
// (any number of concurrent callers inside one tick admit exactly one batch). The batch
// is rate × elapsed, with elapsed capped so a quiet spell can't release a flood at once.
// KEYS: waiting, active, stats, claimed, lastAdmitAt
// ARGV: nowMs, ratePerSec, maxActive, claimWindowMs, heartbeatKeyPrefix, tickMs, maxCatchUpMs, lastAdmitTtlMs
const ADMIT_LUA = `
local now = tonumber(ARGV[1])
local rate = tonumber(ARGV[2])
local maxActive = tonumber(ARGV[3])
local claimMs = tonumber(ARGV[4])
local hbPrefix = ARGV[5]
local tickMs = tonumber(ARGV[6])
local last = tonumber(redis.call('GET', KEYS[5]))
local elapsed = tickMs
if last then elapsed = now - last end
if elapsed < tickMs then return {} end
elapsed = math.min(elapsed, tonumber(ARGV[7]))
redis.call('SET', KEYS[5], ARGV[1], 'PX', ARGV[8])
local batch = math.max(1, math.floor(rate * elapsed / 1000))
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local free = maxActive - redis.call('ZCARD', KEYS[2])
local want = math.min(batch, free)
local admitted = {}
local dropped = 0
local budget = want * 4 + 10 -- bound the script's work even if the queue is full of ghosts
while #admitted < want and budget > 0 do
  local popped = redis.call('ZPOPMIN', KEYS[1], 1)
  if #popped == 0 then break end
  budget = budget - 1
  local token = popped[1]
  if redis.call('EXISTS', hbPrefix .. token) == 1 then
    redis.call('ZADD', KEYS[2], now + claimMs, token)
    redis.call('SREM', KEYS[4], token)
    admitted[#admitted + 1] = token
  else
    dropped = dropped + 1
  end
end
if #admitted > 0 then redis.call('HINCRBY', KEYS[3], 'admitted', #admitted) end
if dropped > 0 then redis.call('HINCRBY', KEYS[3], 'abandoned', dropped) end
-- The rate buyers actually get in, for the ETA. Only ticks that left people waiting say
-- anything about capacity; a tick that emptied the queue just ran out of buyers.
if redis.call('ZCARD', KEYS[1]) > 0 then
  local observed = #admitted * 1000 / elapsed
  local prev = tonumber(redis.call('HGET', KEYS[3], 'admitRate'))
  local rate = observed
  if prev then rate = prev + (1 - math.exp(-elapsed / 2000)) * (observed - prev) end
  redis.call('HSET', KEYS[3], 'admitRate', tostring(rate))
end
return admitted
`;

// Join is idempotent: a session already waiting keeps its place; one already
// admitted stays admitted. A pass that has lapsed counts as gone, so that buyer
// queues again. KEYS: waiting, active, stats, heartbeat
// ARGV: token, score, heartbeatMs, nowMs
const JOIN_LUA = `
redis.call('SET', KEYS[4], '1', 'PX', ARGV[3])
local activeUntil = redis.call('ZSCORE', KEYS[2], ARGV[1])
if activeUntil then
  if tonumber(activeUntil) > tonumber(ARGV[4]) then return 'active' end
  redis.call('ZREM', KEYS[2], ARGV[1])
end
local added = redis.call('ZADD', KEYS[1], 'NX', ARGV[2], ARGV[1])
if added == 1 then redis.call('HINCRBY', KEYS[3], 'joined', 1) return 'joined' end
return 'waiting'
`;

// Poll: refresh the heartbeat while waiting; on the first poll after admission,
// claim the slot (extend the short claim window to the full access window).
// KEYS: waiting, active, heartbeat, claimed   ARGV: token, nowMs, accessWindowMs, heartbeatMs
const STATUS_LUA = `
local now = tonumber(ARGV[2])
local score = redis.call('ZSCORE', KEYS[2], ARGV[1])
if score and tonumber(score) > now then
  if redis.call('SADD', KEYS[4], ARGV[1]) == 1 then
    redis.call('PEXPIRE', KEYS[4], ARGV[3])
    local full = now + tonumber(ARGV[3])
    redis.call('ZADD', KEYS[2], 'XX', 'GT', full, ARGV[1])
    score = full
  end
  return {'admitted', tostring(score)}
end
local rank = redis.call('ZRANK', KEYS[1], ARGV[1])
if not rank then return {'unknown'} end
redis.call('SET', KEYS[3], '1', 'PX', ARGV[4])
return {'waiting', rank, redis.call('ZCARD', KEYS[1]), redis.call('HGET', KEYS[5], 'admitRate') or ''}
`;

export type QueueStatus =
  | { state: 'waiting'; position: number; ahead: number; etaSeconds: number; queueSize: number; letInPerSec: number }
  | { state: 'admitted'; expiresAt: number }
  | { state: 'unknown' };

export interface WaitingRoomOptions {
  admitRatePerSec: number;
  maxActive: number;
  accessWindowSec: number;
  /** An admitted session must pick up its pass within this window or the slot is reclaimed. */
  claimWindowSec?: number;
  /** A waiting session that stops polling for this long is considered gone. */
  heartbeatSec?: number;
  /** Called with the number admitted whenever a batch admits anyone. */
  onAdmitted?: (eventId: string, count: number) => void;
}

/** Admission happens at most once per tick per event. */
export const ADMIT_TICK_MS = 1000;
/** After a quiet spell, admit at most this much time's worth of buyers in one batch. */
export const ADMIT_MAX_CATCH_UP_MS = 5000;

export class WaitingRoom {
  private readonly claimWindowMs: number;
  private readonly heartbeatMs: number;

  constructor(
    private readonly redis: Redis,
    private readonly opts: WaitingRoomOptions,
  ) {
    this.claimWindowMs = (opts.claimWindowSec ?? 30) * 1000;
    this.heartbeatMs = (opts.heartbeatSec ?? 20) * 1000;
  }

  static newSessionId(): string {
    return randomBytes(16).toString('base64url');
  }

  /**
   * @param heartbeatSec override for clients that can't poll (the crowd simulator's
   *   bots are "patient" so they don't each cost a Redis write per second).
   */
  async join(
    eventId: string,
    sessionId: string,
    now = Date.now(),
    heartbeatSec?: number,
  ): Promise<'joined' | 'waiting' | 'active'> {
    // Tie-break same-millisecond joins with a fractional component so ordering is stable.
    const score = now + Math.random() / 1000;
    return (await evalScript(
      this.redis,
      JOIN_LUA,
      4,
      keys.waiting(eventId),
      keys.active(eventId),
      keys.stats(eventId),
      keys.heartbeat(eventId, sessionId),
      sessionId,
      String(score),
      String(heartbeatSec ? heartbeatSec * 1000 : this.heartbeatMs),
      String(now),
    )) as 'joined' | 'waiting' | 'active';
  }

  async status(eventId: string, sessionId: string, now = Date.now()): Promise<QueueStatus> {
    const res = (await evalScript(
      this.redis,
      STATUS_LUA,
      5,
      keys.waiting(eventId),
      keys.active(eventId),
      keys.heartbeat(eventId, sessionId),
      keys.claimed(eventId),
      keys.stats(eventId),
      sessionId,
      String(now),
      String(this.opts.accessWindowSec * 1000),
      String(this.heartbeatMs),
    )) as [string, (string | number)?, number?, string?];
    if (res[0] === 'admitted') return { state: 'admitted', expiresAt: Number(res[1]) };
    if (res[0] === 'unknown') return { state: 'unknown' };
    const rank = Number(res[1]);
    return {
      state: 'waiting',
      position: rank + 1,
      ahead: rank,
      queueSize: Number(res[2]),
      etaSeconds: etaSeconds(rank + 1, res[3] ? Number(res[3]) : null, this.opts.admitRatePerSec),
      // The rate people are really let in (the configured ceiling until one has been measured).
      letInPerSec: res[3] ? Math.round(Math.min(Number(res[3]), this.opts.admitRatePerSec) * 10) / 10 : this.opts.admitRatePerSec,
    };
  }

  /**
   * Admit the next batch if a tick is due, otherwise do nothing. Safe to call on every
   * request from any number of instances: the tick check, the batch and the capacity
   * limit are one atomic script.
   */
  async admit(eventId: string, now = Date.now()): Promise<string[]> {
    const admitted = (await evalScript(
      this.redis,
      ADMIT_LUA,
      5,
      keys.waiting(eventId),
      keys.active(eventId),
      keys.stats(eventId),
      keys.claimed(eventId),
      keys.lastAdmitAt(eventId),
      String(now),
      String(this.opts.admitRatePerSec),
      String(this.opts.maxActive),
      String(this.claimWindowMs),
      keys.heartbeat(eventId, ''),
      String(ADMIT_TICK_MS),
      String(ADMIT_MAX_CATCH_UP_MS),
      String(60 * 60_000),
    )) as string[];
    if (admitted.length) this.opts.onAdmitted?.(eventId, admitted.length);
    return admitted;
  }

  /** Remove sessions that have given up waiting (e.g. after a sell-out). */
  async abandon(eventId: string, sessionIds: string[]): Promise<void> {
    if (sessionIds.length) await this.redis.zrem(keys.waiting(eventId), ...sessionIds);
  }

  /** All currently admitted sessions, in one round trip. */
  async activeSessions(eventId: string, now = Date.now()): Promise<Set<string>> {
    return new Set(await this.redis.zrangebyscore(keys.active(eventId), now, '+inf'));
  }

  async isActive(eventId: string, sessionId: string, now = Date.now()): Promise<boolean> {
    const score = await this.redis.zscore(keys.active(eventId), sessionId);
    return score !== null && Number(score) > now;
  }

  /**
   * Give the session's shopping slot back to the queue.
   * `graceSec` keeps the pass valid briefly so the client can still retry a request
   * whose response it lost (idempotent replay) and view its confirmation.
   */
  async release(eventId: string, sessionId: string, graceSec = 0, now = Date.now()): Promise<void> {
    if (graceSec <= 0) {
      await this.redis.zrem(keys.active(eventId), sessionId);
      return;
    }
    // XX: only if still active. LT: only ever shorten the window, never extend it.
    await this.redis.zadd(keys.active(eventId), 'XX', 'LT', now + graceSec * 1000, sessionId);
  }

  async snapshot(eventId: string, now = Date.now()) {
    const [waiting, active, stats] = await Promise.all([
      this.redis.zcard(keys.waiting(eventId)),
      this.redis.zcount(keys.active(eventId), now, '+inf'),
      this.redis.hgetall(keys.stats(eventId)),
    ]);
    return {
      waiting,
      active,
      joined: Number(stats.joined ?? 0),
      admitted: Number(stats.admitted ?? 0),
      abandoned: Number(stats.abandoned ?? 0),
      admitRatePerSec: this.opts.admitRatePerSec,
      maxActive: this.opts.maxActive,
    };
  }
}
