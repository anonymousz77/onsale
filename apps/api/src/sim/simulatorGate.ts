import type { Redis } from 'ioredis';
import type { Config } from '../config.js';
import { AppError } from '../lib/errors.js';
import { keys, evalScript } from '../lib/redis.js';

// One atomic check-and-claim across all instances: refuse inside the cooldown or past the
// daily cap, otherwise start the cooldown and count the run.
// KEYS: cooldown, runs-today   ARGV: cooldownMs, maxPerDay, runsKeyTtlSec
const CLAIM_LUA = `
local cooldownMs = tonumber(ARGV[1])
local maxPerDay = tonumber(ARGV[2])
if cooldownMs > 0 and redis.call('EXISTS', KEYS[1]) == 1 then
  return {'cooldown', redis.call('PTTL', KEYS[1])}
end
if maxPerDay > 0 and tonumber(redis.call('GET', KEYS[2]) or '0') >= maxPerDay then
  return {'daily_limit', 0}
end
if cooldownMs > 0 then redis.call('SET', KEYS[1], '1', 'PX', cooldownMs) end
if maxPerDay > 0 then
  redis.call('INCR', KEYS[2])
  redis.call('EXPIRE', KEYS[2], ARGV[3])
end
return {'ok', 0}
`;

/**
 * Claim a simulator run, or throw 429. Keeps the public demo inside the free Redis quota:
 * a run of SIMULATOR_MAX_BOTS buyers costs a known number of commands (ADR 0006).
 */
export async function claimSimulatorRun(
  redis: Redis,
  config: Pick<Config, 'SIMULATOR_COOLDOWN_SEC' | 'SIMULATOR_RUNS_PER_DAY'>,
  now = new Date(),
): Promise<void> {
  if (config.SIMULATOR_COOLDOWN_SEC === 0 && config.SIMULATOR_RUNS_PER_DAY === 0) return;
  const day = now.toISOString().slice(0, 10);
  const [verdict, ttlMs] = (await evalScript(
    redis,
    CLAIM_LUA,
    2,
    keys.simulatorCooldown(),
    keys.simulatorRuns(day),
    String(config.SIMULATOR_COOLDOWN_SEC * 1000),
    String(config.SIMULATOR_RUNS_PER_DAY),
    String(2 * 24 * 60 * 60),
  )) as [string, number];
  if (verdict === 'cooldown') {
    const wait = Math.max(1, Math.ceil(Number(ttlMs) / 1000));
    throw new AppError(429, 'simulator_cooldown', `The crowd simulator rests between runs. Try again in ${wait} s.`);
  }
  if (verdict === 'daily_limit') {
    throw new AppError(
      429,
      'simulator_daily_limit',
      'The crowd simulator has run as often as it can today. Try again tomorrow (UTC).',
    );
  }
}

/** When the cooldown lets the next crowd start, or null if it already may. */
export async function nextSimulatorRunAt(redis: Redis, now = Date.now()): Promise<number | null> {
  const ttl = await redis.pttl(keys.simulatorCooldown());
  return ttl > 0 ? now + ttl : null;
}
