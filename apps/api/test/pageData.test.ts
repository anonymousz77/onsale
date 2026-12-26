import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { transition } from '../src/checkout/transition.js';
import { withTx } from '../src/db/pool.js';
import { keys } from '../src/lib/redis.js';
import { firstSeats, guestToken, reset, setup, type TestContext } from './helpers.js';

/** What the pages print comes from the API: the hold time, the let-in rate, the crowd's progress, the receipt. */
let ctx: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup({
    DEMO_MODE: 'true',
    HOLD_TTL_SEC: '240',
    ACCESS_WINDOW_SEC: '480',
    ADMIT_RATE_PER_SEC: '25',
    SIMULATOR_COOLDOWN_SEC: '300',
    SIMULATOR_RUNS_PER_DAY: '50',
  });
  app = await buildApp(ctx.services);
});
afterAll(async () => {
  ctx.services.simulator.clear();
  await app.close();
  await ctx.close();
});
beforeEach(() => reset(ctx));

async function paidOrder(method = 'pm_card_visa', eventId = ctx.eventId) {
  const seatIds = await firstSeats(ctx, 1);
  const orderId = await withTx(ctx.db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 's', 100, 10, 110) RETURNING id`,
      [eventId],
    );
    const id = rows[0]!.id;
    await tx.query('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [id, eventId, seatIds[0]]);
    await tx.query(
      `INSERT INTO payments (order_id, provider, provider_ref, method, status, amount_cents) VALUES ($1, 'mock', $2, $3, 'succeeded', 110)`,
      [id, `pi_${id}`, method],
    );
    await transition(tx, id, 'pending', 'paid', { paymentStatus: 'succeeded', paymentRef: `pi_${id}` });
    return id;
  });
  await ctx.services.outbox.drain();
  return orderId;
}

describe('data the redesigned pages need', () => {
  it('the event carries the real hold time, shopping time, seat limit and admission rate', async () => {
    const res = await app.inject({ url: `/events/${ctx.eventId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().rules).toEqual({ holdSeconds: 240, passSeconds: 480, maxSeats: 8, admitPerSecond: 25 });
  });

  it('a waiting buyer is told how many people are being let in each second', async () => {
    // Fill the store so the next buyer has to wait.
    await ctx.redis.zadd(keys.waiting(ctx.eventId), 1, 'ahead-1', 2, 'ahead-2');
    await ctx.redis.hset(keys.stats(ctx.eventId), 'admitRate', '12.5');
    await ctx.redis.set(keys.lastAdmitAt(ctx.eventId), String(Date.now() + 60_000));
    const join = await app.inject({
      method: 'POST',
      url: `/events/${ctx.eventId}/queue`,
      headers: { authorization: `Bearer ${await guestToken(app)}` },
      payload: {},
    });
    expect(join.json()).toMatchObject({ state: 'waiting', position: 3, letInPerSec: 12.5 });
  });

  it('with no measured rate yet, the configured admission rate is reported', async () => {
    await ctx.redis.zadd(keys.waiting(ctx.eventId), 1, 'ahead-1');
    await ctx.redis.set(keys.lastAdmitAt(ctx.eventId), String(Date.now() + 60_000));
    const join = await app.inject({
      method: 'POST',
      url: `/events/${ctx.eventId}/queue`,
      headers: { authorization: `Bearer ${await guestToken(app)}` },
      payload: {},
    });
    expect(join.json()).toMatchObject({ state: 'waiting', letInPerSec: 25 });
  });

  it('stats report how big the running crowd was and when the next one may start', async () => {
    const before = await app.inject({ url: `/events/${ctx.eventId}/stats` });
    expect(before.json().simulator).toMatchObject({ activeBots: 0, runTotal: 0, nextRunAt: null });

    const started = Date.now();
    const sim = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/simulate`, payload: { bots: 40 } });
    expect(sim.statusCode).toBe(200);
    ctx.services.stats.invalidate(ctx.eventId);
    const during = (await app.inject({ url: `/events/${ctx.eventId}/stats` })).json().simulator;
    expect(during.runTotal).toBe(40);
    expect(during.activeBots).toBeGreaterThan(0);
    expect(during.activeBots).toBeLessThanOrEqual(40);
    expect(during.nextRunAt).toBeGreaterThanOrEqual(started + 299_000);
    expect(during.nextRunAt).toBeLessThanOrEqual(Date.now() + 300_000);
  });

  it('a ticket for another night names the event it is for', async () => {
    const orderId = await paidOrder();
    const { rows } = await ctx.db.query<{ code: string }>('SELECT code FROM tickets WHERE order_id = $1', [orderId]);
    const res = await app.inject({ method: 'POST', url: '/tickets/verify', payload: { code: rows[0]!.code, eventId: randomUUID() } });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatchObject({
      code: 'wrong_event',
      ticketEvent: { name: expect.stringContaining('Midnight Signal'), startsAt: expect.any(String) },
    });
  });

  it('an order says which test card paid for it', async () => {
    const orderId = await paidOrder('pm_card_visa_slow');
    const token = await ctx.services.tokens.issueOrder(orderId);
    const res = await app.inject({ url: `/orders/${orderId}`, headers: { authorization: `Bearer ${token}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().paymentMethod).toBe('pm_card_visa_slow');
  });
});
