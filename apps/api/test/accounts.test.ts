import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { checkout } from '../src/checkout/checkout.js';
import { resetEvent } from '../src/events/reset.js';
import { admitNow, firstSeats, reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup({ MAX_ACTIVE_SESSIONS: '3' });
  app = await buildApp(ctx.services);
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(() => reset(ctx));

const ip = () => `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
async function guest(): Promise<{ id: string; token: string }> {
  const s = (await app.inject({ method: 'POST', url: '/auth/guest', remoteAddress: ip() })).json();
  return { id: s.user.id, token: s.userAccessToken };
}
const join = (userToken: string) =>
  app.inject({ method: 'POST', url: `/events/${ctx.eventId}/queue`, headers: bearer(userToken), payload: {} });

/** Join, get admitted, buy `n` seats; returns the order id. */
async function buy(userToken: string, n: number, offset: number): Promise<string> {
  const queueToken = (await join(userToken)).json().queueToken;
  await admitNow(ctx);
  const pass = (await app.inject({ url: `/events/${ctx.eventId}/queue/status`, headers: bearer(queueToken) })).json().accessToken;
  const seatIds = await firstSeats(ctx, n, offset);
  await app.inject({ method: 'PUT', url: `/events/${ctx.eventId}/cart`, headers: bearer(pass), payload: { seatIds } });
  const res = await app.inject({
    method: 'POST',
    url: `/events/${ctx.eventId}/checkout`,
    headers: { ...bearer(pass), 'idempotency-key': randomUUID() },
    payload: { seatIds, paymentMethod: 'pm_card_visa' },
  });
  expect(res.statusCode).toBe(201);
  return res.json().orderId;
}

describe('one place in line per user', () => {
  it('a second tab gets the same queue position, not a new one', async () => {
    const [a, b] = [await guest(), await guest()];
    // Fill the store so these two wait in line.
    for (let i = 0; i < 3; i++) await join((await guest()).token);
    await admitNow(ctx);
    const firstTab = (await join(a.token)).json();
    await join(b.token);
    const secondTab = (await join(a.token)).json();
    expect(firstTab).toMatchObject({ state: 'waiting', position: 1 });
    expect(secondTab).toMatchObject({ state: 'waiting', position: 1, queueSize: 2 });
    expect(await ctx.services.room.status(ctx.eventId, a.id)).toMatchObject({ state: 'waiting', position: 1 });
  });

  it('joining needs a user', async () => {
    const res = await app.inject({ method: 'POST', url: `/events/${ctx.eventId}/queue`, payload: {} });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('auth_required');
  });

  it('a queue token from before accounts is refused', async () => {
    const old = await new SignJWT({ evt: ctx.eventId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('k2Zq3m7a9Wb1x8Yc4Vd6Ue')
      .setAudience('onsale:queue')
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(new TextEncoder().encode(ctx.config.ACCESS_TOKEN_SECRET));
    const res = await app.inject({ url: `/events/${ctx.eventId}/queue/status`, headers: bearer(old) });
    expect(res.statusCode).toBe(401);
  });
});

describe('orders belong to their buyer', () => {
  it('checkout records the user, /me/orders lists only theirs, and /orders/:id opens for the owner only', async () => {
    const [alice, bob] = [await guest(), await guest()];
    const aliceOrder = await buy(alice.token, 2, 0);
    await buy(bob.token, 1, 10);

    const owner = await ctx.db.query('SELECT user_id FROM orders WHERE id = $1', [aliceOrder]);
    expect(owner.rows[0].user_id).toBe(alice.id);

    const mine = await app.inject({ url: '/me/orders', headers: bearer(alice.token) });
    expect(mine.statusCode).toBe(200);
    expect(mine.json().orders).toHaveLength(1);
    expect(mine.json().orders[0]).toMatchObject({
      orderId: aliceOrder,
      eventId: ctx.eventId,
      status: 'paid',
      seats: expect.arrayContaining([expect.objectContaining({ section: expect.any(String) })]),
      ticketCount: 2,
    });

    expect((await app.inject({ url: `/orders/${aliceOrder}`, headers: bearer(alice.token) })).statusCode).toBe(200);
    const other = await app.inject({ url: `/orders/${aliceOrder}`, headers: bearer(bob.token) });
    expect(other.statusCode).toBe(403);
    expect(other.json().error.code).toBe('forbidden');
  });
});

describe('at most 8 seats per person per event', () => {
  const totalOf = async (userId: string) =>
    (
      await ctx.db.query('SELECT seats FROM event_purchase_totals WHERE event_id = $1 AND user_id = $2', [ctx.eventId, userId])
    ).rows[0]?.seats ?? 0;
  const order = (userId: string, seatIds: string[], paymentMethod = 'pm_card_visa') =>
    checkout(ctx.services, { eventId: ctx.eventId, session: userId, userId, idempotencyKey: randomUUID(), seatIds, paymentMethod });

  it('two orders at once that together pass 8 seats: exactly one goes through', async () => {
    const u = await guest();
    await ctx.db.query('INSERT INTO users (id) VALUES ($1)', [u.id]);
    await ctx.db.query('INSERT INTO event_purchase_totals (event_id, user_id, seats) VALUES ($1, $2, 1)', [ctx.eventId, u.id]);
    const seats = await firstSeats(ctx, 8);
    await ctx.services.holds.hold(ctx.eventId, u.id, seats);

    const results = await Promise.all([order(u.id, seats.slice(0, 4)), order(u.id, seats.slice(4))]);
    expect(results.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const refused = results.find((r) => r.statusCode === 409)!;
    expect(refused.body).toMatchObject({ error: { code: 'limit_reached', remaining: 3 } });
    expect(await totalOf(u.id)).toBe(5);
    const orders = await ctx.db.query('SELECT count(*)::int AS n FROM orders WHERE user_id = $1', [u.id]);
    expect(orders.rows[0].n).toBe(1); // the refused one left no order behind
  });

  it('a declined order gives its seats back to the allowance', async () => {
    const u = await guest();
    const seats = await firstSeats(ctx, 3);
    await ctx.services.holds.hold(ctx.eventId, u.id, seats);
    expect((await order(u.id, seats, 'pm_card_chargeDeclined')).statusCode).toBe(402);
    expect(await totalOf(u.id)).toBe(0);
  });

  it('the cart refuses more seats than are left, and says how many are left', async () => {
    const u = await guest();
    await buy(u.token, 6, 0);
    const queueToken = (await join(u.token)).json().queueToken;
    await admitNow(ctx);
    const pass = (await app.inject({ url: `/events/${ctx.eventId}/queue/status`, headers: bearer(queueToken) })).json().accessToken;
    const tooMany = await app.inject({
      method: 'PUT',
      url: `/events/${ctx.eventId}/cart`,
      headers: bearer(pass),
      payload: { seatIds: await firstSeats(ctx, 3, 20) },
    });
    expect(tooMany.statusCode).toBe(409);
    expect(tooMany.json().error).toMatchObject({ code: 'limit_reached', remaining: 2 });
    const cart = await app.inject({ url: `/events/${ctx.eventId}/cart`, headers: bearer(pass) });
    expect(cart.json()).toMatchObject({ seatIds: [], remaining: 2 });
  });

  it('a reset clears everyone\'s totals', async () => {
    const u = await guest();
    await buy(u.token, 2, 0);
    expect(await totalOf(u.id)).toBe(2);
    await resetEvent(ctx.services, ctx.eventId);
    expect(await totalOf(u.id)).toBe(0);
  });
});
