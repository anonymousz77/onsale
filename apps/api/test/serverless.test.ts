import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { keys } from '../src/lib/redis.js';
import { reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
let background: Promise<unknown>[];
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup({ MAINTENANCE_TOKEN: 'm'.repeat(32) });
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await reset(ctx);
  background = [];
});
afterEach(async () => {
  ctx.services.simulator.stop();
  ctx.services.simulator.clear();
  await app?.close();
});

async function build(config: Partial<TestContext['config']> = {}) {
  app = await buildApp({
    ...ctx.services,
    config: { ...ctx.config, ...config },
    background: (p) => void background.push(p),
  });
  return app;
}

describe('maintenance triggers', () => {
  it('the maintenance endpoint without the token returns 401', async () => {
    await build();
    const none = await app.inject({ method: 'POST', url: '/internal/maintenance' });
    expect(none.statusCode).toBe(401);
    const wrong = await app.inject({ method: 'POST', url: '/internal/maintenance', headers: { authorization: 'Bearer nope' } });
    expect(wrong.statusCode).toBe(401);
  });

  it('the maintenance endpoint with the token runs maintenance', async () => {
    await build();
    const res = await app.inject({
      method: 'POST',
      url: '/internal/maintenance',
      headers: { authorization: `Bearer ${'m'.repeat(32)}` },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ran: true });
  });

  it('queue traffic starts maintenance in the background at most once per 30 s', async () => {
    await build();
    for (let i = 0; i < 3; i++) {
      expect((await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/queue`, payload: {} })).statusCode).toBe(200);
    }
    expect(background).toHaveLength(1);
    await Promise.all(background);
    expect(await ctx.redis.pttl(keys.maintenanceTrigger())).toBeGreaterThan(25_000);
    expect(await ctx.redis.exists(keys.purgeGate())).toBe(1); // maintenance really ran
  });
});

describe('the crowd simulator on a free Redis quota', () => {
  const live = { DEMO_MODE: true, SIMULATOR_MAX_BOTS: 300, SIMULATOR_COOLDOWN_SEC: 300, SIMULATOR_RUNS_PER_DAY: 1 };

  it('caps the crowd, runs it in the background, and refuses runs inside the cooldown or past the daily cap', async () => {
    await build(live);
    const first = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/simulate`, payload: { bots: 500 } });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual({ spawned: 300 });
    expect(background).toHaveLength(1); // the bot loop, kept alive by waitUntil on Vercel

    const second = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/simulate`, payload: { bots: 10 } });
    expect(second.statusCode).toBe(429);
    expect(second.json().error.code).toBe('simulator_cooldown');

    ctx.services.simulator.clear();
    await ctx.redis.del(keys.simulatorCooldown());
    const third = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/simulate`, payload: { bots: 10 } });
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('simulator_daily_limit');
  });

  it('a run that outlives its time limit is stopped and its bots leave the line', async () => {
    await ctx.services.simulator.spawn(ctx.eventId, 50);
    const started = Date.now();
    await ctx.services.simulator.drain(ctx.eventId, 100);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(ctx.services.simulator.activeBots).toBe(0);
    expect((await ctx.services.room.snapshot(ctx.eventId)).waiting).toBe(0);
  });
});
