import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { createRedis, keys } from '../src/lib/redis.js';
import { loadConfig } from '../src/config.js';
import { admitNow, reset, setup, type TestContext, guestToken } from './helpers.js';

let ctx: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup();
  app = await buildApp(ctx.services);
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(() => reset(ctx));

async function enterStore(): Promise<{ queueToken: string; token: string }> {
  const join = await app.inject({
    method: 'POST',
    url: `/events/${ctx.eventId}/queue`,
    headers: { authorization: `Bearer ${await guestToken(app)}` },
    payload: {},
  });
  expect(join.statusCode).toBe(200);
  const { queueToken } = join.json();
  await admitNow(ctx);
  const status = await app.inject({
    url: `/events/${ctx.eventId}/queue/status`,
    headers: { authorization: `Bearer ${queueToken}` },
  });
  const body = status.json();
  expect(body.state).toBe('admitted');
  return { queueToken, token: body.accessToken };
}

describe('HTTP API', () => {
  it('polling the queue admits buyers by itself, with no background loop', async () => {
    const join = await app.inject({
      method: 'POST',
      url: `/events/${ctx.eventId}/queue`,
      headers: { authorization: `Bearer ${await guestToken(app)}` },
      payload: {},
    });
    const { queueToken } = join.json();
    const status = await app.inject({
      url: `/events/${ctx.eventId}/queue/status`,
      headers: { authorization: `Bearer ${queueToken}` },
    });
    expect(status.json().state).toBe('admitted');
  });

  it('50 concurrent /stats calls run the sales query once, and the response is CDN-cacheable', async () => {
    const spy = vi.spyOn(ctx.services.events, 'salesSummary');
    try {
      const responses = await Promise.all(Array.from({ length: 50 }, () => app.inject({ url: `/events/${ctx.eventId}/stats` })));
      for (const res of responses) expect(res.statusCode).toBe(200);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(responses[0]!.headers['cache-control']).toBe('public, s-maxage=1, stale-while-revalidate=2');
    } finally {
      spy.mockRestore();
    }
  });

  it('the event response is cacheable at the edge for 30 s', async () => {
    const res = await app.inject({ url: `/events/${ctx.eventId}` });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, s-maxage=30');
  });

  it('the sold-set loaded flag expires, and reloading never drops a seat already marked sold', async () => {
    const { seats } = await ctx.services.events.seats(ctx.eventId);
    const ttl = await ctx.redis.ttl(keys.soldLoaded(ctx.eventId));
    expect(ttl).toBeGreaterThan(0);
    // A sale landing between the Postgres read and the reload must survive it.
    await ctx.redis.sadd(keys.sold(ctx.eventId), seats[0]!.id);
    await ctx.redis.del(keys.soldLoaded(ctx.eventId));
    await ctx.services.events.ensureSoldLoaded(ctx.eventId);
    expect(await ctx.redis.sismember(keys.sold(ctx.eventId), seats[0]!.id)).toBe(1);
    expect(await ctx.redis.ttl(keys.sold(ctx.eventId))).toBeGreaterThan(0);
  });

  it('unknown events get 404 and leave nothing behind in the caches or Redis', async () => {
    const redisKeysBefore = await ctx.redis.dbsize();
    const cachedBefore = ctx.services.events.cacheSize() + ctx.services.seatMap.cacheSize();
    for (let i = 0; i < 10; i++) {
      const id = randomUUID();
      for (const path of ['', '/seats', '/availability', '/stats']) {
        const res = await app.inject({ url: `/events/${id}${path}` });
        expect(res.statusCode, `GET /events/<random>${path}`).toBe(404);
      }
      expect(
        (
          await app.inject({
            method: 'POST',
            url: `/events/${id}/queue`,
            headers: { authorization: `Bearer ${await guestToken(app)}` },
            payload: {},
          })
        ).statusCode,
      ).toBe(404);
    }
    expect(ctx.services.events.cacheSize() + ctx.services.seatMap.cacheSize()).toBe(cachedBefore);
    expect(await ctx.redis.dbsize()).toBe(redisKeysBefore);
  });

  it('demo-only endpoints are off unless DEMO_MODE is on: /simulate returns 403 by default', async () => {
    const defaults = loadConfig({ NODE_ENV: 'test' });
    const plain = await buildApp({ ...ctx.services, config: { ...ctx.config, ...pickDemoFlags(defaults) } });
    try {
      const res = await plain.inject({ method: 'POST', url: `/events/${ctx.eventId}/simulate`, payload: { bots: 5 } });
      expect(res.statusCode).toBe(403);
    } finally {
      await plain.close();
      ctx.services.simulator.stop();
    }
  });

  it('polling the queue without a valid queue token returns 401', async () => {
    const url = `/events/${ctx.eventId}/queue/status`;
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { authorization: 'Bearer not-a-real-token' } })).statusCode).toBe(401);
  });

  it('rate limits by the real client address: forged X-Forwarded-For values share one limit', async () => {
    const limited = await buildApp({
      ...ctx.services,
      config: { ...ctx.config, RATE_LIMIT_ENABLED: true, RATE_LIMIT_PER_MIN: 5 },
    });
    try {
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) {
        const res = await limited.inject({ url: `/events/${ctx.eventId}`, headers: { 'x-forwarded-for': `203.0.113.${i}` } });
        codes.push(res.statusCode);
      }
      expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    } finally {
      await limited.close();
    }
  });

  it('reports not ready (503) when Redis is down, while /livez stays 200', async () => {
    const deadRedis = createRedis('redis://127.0.0.1:1'); // nothing listens on port 1
    deadRedis.on('error', () => undefined);
    const broken = await buildApp({ ...ctx.services, redis: deadRedis });
    try {
      const health = await broken.inject({ url: '/health' });
      expect(health.statusCode).toBe(503);
      expect(health.json()).toMatchObject({ ok: false, db: true, redis: false });
      expect((await broken.inject({ url: '/readyz' })).statusCode).toBe(503);
      expect((await broken.inject({ url: '/livez' })).statusCode).toBe(200);
    } finally {
      await broken.close();
      deadRedis.disconnect();
    }
  });

  it('lets the web app call every method it uses cross-origin (CORS preflight)', async () => {
    // The web app is served from a different origin than the API, so browsers send a
    // preflight for each non-simple request. app.inject skips CORS, so test it explicitly.
    for (const method of ['POST', 'PUT', 'DELETE']) {
      const res = await app.inject({
        method: 'OPTIONS',
        url: `/events/${ctx.eventId}/cart`,
        headers: {
          origin: 'http://localhost:5173',
          'access-control-request-method': method,
          'access-control-request-headers': 'authorization,content-type,idempotency-key',
        },
      });
      expect(res.statusCode, method).toBe(204);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(String(res.headers['access-control-allow-methods']), method).toContain(method);
    }
    const foreign = await app.inject({
      method: 'OPTIONS',
      url: `/events/${ctx.eventId}/cart`,
      headers: { origin: 'https://evil.example', 'access-control-request-method': 'PUT' },
    });
    expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('resolves events by slug and serves the seat map', async () => {
    const event = (await app.inject({ url: '/events/midnight-signal-live' })).json();
    expect(event.id).toBe(ctx.eventId);
    const seatsRes = await app.inject({ url: `/events/${ctx.eventId}/seats` });
    expect(seatsRes.headers['cache-control']).toContain('max-age');
    const seats = seatsRes.json().seats;
    expect(seats).toHaveLength(696);
    const avail = (await app.inject({ url: `/events/${ctx.eventId}/availability` })).json();
    expect(avail.states).toBe('a'.repeat(696));
    expect(avail).toMatchObject({ available: 696, sold: 0 });
    expect(avail).not.toHaveProperty('mine'); // per-buyer data needs the access pass (GET /cart)
  });

  it('blocks the cart and checkout for sessions that skipped the queue', async () => {
    const res = await app.inject({ method: 'PUT', url: `/events/${ctx.eventId}/cart`, payload: { seatIds: [] } });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('access_required');

    const forged = await app.inject({
      method: 'PUT',
      url: `/events/${ctx.eventId}/cart`,
      headers: { authorization: 'Bearer not.a.jwt' },
      payload: { seatIds: [] },
    });
    expect(forged.statusCode).toBe(401);
  });

  it('runs the full journey: queue → admitted → hold → pay → sold', async () => {
    const { token } = await enterStore();
    const auth = { authorization: `Bearer ${token}` };
    const seats = (await app.inject({ url: `/events/${ctx.eventId}/seats` })).json().seats.slice(0, 2);
    const seatIds = seats.map((s: { id: string }) => s.id);

    const hold = await app.inject({ method: 'PUT', url: `/events/${ctx.eventId}/cart`, headers: auth, payload: { seatIds } });
    expect(hold.statusCode).toBe(200);

    const avail = (await app.inject({ url: `/events/${ctx.eventId}/availability` })).json();
    expect(avail.states.slice(0, 2)).toBe('hh');
    const cart = (await app.inject({ url: `/events/${ctx.eventId}/cart`, headers: auth })).json();
    expect([...cart.seatIds].sort()).toEqual([...seatIds].sort());

    const missingKey = await app.inject({
      method: 'POST',
      url: `/events/${ctx.eventId}/checkout`,
      headers: auth,
      payload: { seatIds, paymentMethod: 'pm_card_visa' },
    });
    expect(missingKey.statusCode).toBe(400);

    const key = randomUUID();
    const pay = () =>
      app.inject({
        method: 'POST',
        url: `/events/${ctx.eventId}/checkout`,
        headers: { ...auth, 'idempotency-key': key },
        payload: { seatIds, paymentMethod: 'pm_card_visa' },
      });
    const paid = await pay();
    expect(paid.statusCode).toBe(201);
    // Lost-response retry within the grace window replays rather than 401s.
    const replay = await pay();
    expect(replay.statusCode).toBe(201);
    expect(replay.json().orderId).toBe(paid.json().orderId);

    expect((await app.inject({ url: `/events/${ctx.eventId}/availability` })).json().states.slice(0, 2)).toBe('ss');
    const stats = (await app.inject({ url: `/events/${ctx.eventId}/stats` })).json();
    expect(stats.sales).toMatchObject({ ticketsSold: 2, oversold: 0, paidOrders: 1 });
  });

  it('returns 409 with the contested seat when someone else holds it', async () => {
    const a = await enterStore();
    const b = await enterStore();
    const seatId = (await app.inject({ url: `/events/${ctx.eventId}/seats` })).json().seats[5].id;
    await app.inject({
      method: 'PUT',
      url: `/events/${ctx.eventId}/cart`,
      headers: { authorization: `Bearer ${a.token}` },
      payload: { seatIds: [seatId] },
    });
    const res = await app.inject({
      method: 'PUT',
      url: `/events/${ctx.eventId}/cart`,
      headers: { authorization: `Bearer ${b.token}` },
      payload: { seatIds: [seatId] },
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({ code: 'seat_held', seatId });
  });

  it('enforces the per-session seat limit', async () => {
    const { token } = await enterStore();
    const seatIds = (await app.inject({ url: `/events/${ctx.eventId}/seats` }))
      .json()
      .seats.slice(0, 9)
      .map((s: { id: string }) => s.id);
    const res = await app.inject({
      method: 'PUT',
      url: `/events/${ctx.eventId}/cart`,
      headers: { authorization: `Bearer ${token}` },
      payload: { seatIds },
    });
    expect(res.statusCode).toBe(400);
  });

  it('only allows a public reset once the demo is nearly sold out', async () => {
    const res = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/reset` });
    expect(res.json()).toMatchObject({ error: { code: 'admin_required' } });
    expect(res.statusCode).toBe(403);
  });

  it('exposes Prometheus metrics and OpenAPI docs', async () => {
    expect((await app.inject({ url: '/metrics' })).body).toContain('onsale_checkouts_total');
    expect((await app.inject({ url: '/docs/json' })).json().paths).toHaveProperty('/events/{eventId}/checkout');
  });
});

/** Whatever flags gate the demo-only endpoints, taken from a config with nothing set. */
function pickDemoFlags(c: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(c).filter(([k]) => /DEMO|SIMULATOR/.test(k)));
}
