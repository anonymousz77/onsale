import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { redisTls } from '../src/lib/redis.js';

const newKey = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
const ticketKey = newKey();
const authKey = newKey();

describe('config', () => {
  it('rejects a pasted redis-cli command without echoing the password', () => {
    const secret = 'sup3rS3cretPassw0rd';
    const bad = `redis-cli --tls -u redis://default:${secret}@example.upstash.io:6379`;
    let message = '';
    try {
      loadConfig({ REDIS_URL: bad });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/REDIS_URL: must be a single redis:\/\/ or rediss:\/\/ URL/);
    expect(message).not.toContain(secret);
  });

  it('refuses to start in production without TICKET_SIGNING_KEY, and makes a throwaway one for development and test', () => {
    expect(() => loadConfig({ NODE_ENV: 'production', ACCESS_TOKEN_SECRET: 'x'.repeat(64) })).toThrow(/TICKET_SIGNING_KEY/);
    expect(
      loadConfig({
        NODE_ENV: 'production',
        ACCESS_TOKEN_SECRET: 'x'.repeat(64),
        TICKET_SIGNING_KEY: ticketKey,
        AUTH_SIGNING_KEY: authKey,
      }).TICKET_SIGNING_KEY,
    ).toBe(ticketKey);
    const dev = loadConfig({ NODE_ENV: 'test' }).TICKET_SIGNING_KEY;
    expect(dev).toBe(loadConfig({ NODE_ENV: 'test' }).TICKET_SIGNING_KEY); // stable within one process
  });

  it('refuses to start in production without AUTH_SIGNING_KEY, and makes a throwaway one for development and test', () => {
    const prod = { NODE_ENV: 'production', ACCESS_TOKEN_SECRET: 'x'.repeat(64), TICKET_SIGNING_KEY: ticketKey };
    expect(() => loadConfig(prod)).toThrow(/AUTH_SIGNING_KEY/);
    expect(loadConfig({ ...prod, AUTH_SIGNING_KEY: authKey }).AUTH_SIGNING_KEY).toBe(authKey);
    const dev = loadConfig({ NODE_ENV: 'test' }).AUTH_SIGNING_KEY;
    expect(dev).not.toBe(loadConfig({ NODE_ENV: 'test' }).TICKET_SIGNING_KEY);
  });

  it('refuses to start in production without ACCESS_TOKEN_SECRET', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow(/ACCESS_TOKEN_SECRET/);
    expect(
      loadConfig({
        NODE_ENV: 'production',
        ACCESS_TOKEN_SECRET: 'x'.repeat(64),
        TICKET_SIGNING_KEY: ticketKey,
        AUTH_SIGNING_KEY: authKey,
      }).ACCESS_TOKEN_SECRET,
    ).toHaveLength(64);
  });

  it('sizes itself for Vercel: small pool, transaction pooler, capped simulator, no maintenance timer', () => {
    const vercel = loadConfig({ VERCEL: '1', NODE_ENV: 'test' });
    expect(vercel).toMatchObject({
      PG_POOL_MAX: 3,
      DATABASE_POOLER: 'transaction',
      SIMULATOR_MAX_BOTS: 300,
      SIMULATOR_COOLDOWN_SEC: 300,
      SIMULATOR_RUNS_PER_DAY: 1,
      MAINTENANCE_INTERVAL_MS: 0,
      RATE_LIMIT_STORE: 'memory',
    });
    const node = loadConfig({ NODE_ENV: 'test' });
    expect(node).toMatchObject({
      PG_POOL_MAX: 10,
      DATABASE_POOLER: 'none',
      SIMULATOR_MAX_BOTS: 2000,
      SIMULATOR_COOLDOWN_SEC: 0,
      SIMULATOR_RUNS_PER_DAY: 0,
      MAINTENANCE_INTERVAL_MS: 30_000,
      RATE_LIMIT_STORE: 'redis',
    });
    // Explicit settings win over the platform defaults.
    expect(loadConfig({ VERCEL: '1', NODE_ENV: 'test', PG_POOL_MAX: '5', SIMULATOR_RUNS_PER_DAY: '4' })).toMatchObject({
      PG_POOL_MAX: 5,
      SIMULATOR_RUNS_PER_DAY: 4,
    });
  });

  it('accepts redis:// and rediss:// URLs', () => {
    expect(loadConfig({ REDIS_URL: 'rediss://default:pw@host.upstash.io:6379' }).REDIS_URL).toMatch(/^rediss:/);
    expect(loadConfig({ REDIS_URL: 'redis://localhost:6379/2' }).REDIS_URL).toBe('redis://localhost:6379/2');
  });
});

describe('redisTls', () => {
  it('uses TLS for rediss:// and for Upstash hosts pasted as redis://', () => {
    expect(redisTls('rediss://h:6379')).toEqual({});
    expect(redisTls('redis://default:pw@cosmic-kiwi.upstash.io:6379')).toEqual({});
    expect(redisTls('redis://localhost:6379')).toBeUndefined();
  });
});
