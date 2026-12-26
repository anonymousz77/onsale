import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { admitNow, firstSeats, reset, setup, type TestContext, guestToken } from './helpers.js';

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

async function enterStore(): Promise<string> {
  const join = await app.inject({
    method: 'POST',
    url: `/events/${ctx.eventId}/queue`,
    headers: { authorization: `Bearer ${await guestToken(app)}` },
    payload: {},
  });
  await admitNow(ctx);
  const status = await app.inject({
    url: `/events/${ctx.eventId}/queue/status`,
    headers: { authorization: `Bearer ${join.json().queueToken}` },
  });
  return status.json().accessToken;
}

async function buy(seatIds: string[], paymentMethod = 'pm_card_visa', key = randomUUID()) {
  const token = await enterStore();
  const auth = { authorization: `Bearer ${token}` };
  await app.inject({ method: 'PUT', url: `/events/${ctx.eventId}/cart`, headers: auth, payload: { seatIds } });
  const send = () =>
    app.inject({
      method: 'POST',
      url: `/events/${ctx.eventId}/checkout`,
      headers: { ...auth, 'idempotency-key': key },
      payload: { seatIds, paymentMethod },
    });
  return { res: await send(), retry: send, accessToken: token };
}

const lookup = (orderId: string, token?: string) =>
  app.inject({ url: `/orders/${orderId}`, headers: token ? { authorization: `Bearer ${token}` } : {} });

/** A checkout that crashed after confirming: pending for `ageSec`, payment confirming with the provider. */
async function stalePending(ageSec: number): Promise<{ orderId: string; seatIds: string[] }> {
  const seatIds = await firstSeats(ctx, 2, 10);
  const { rows } = await ctx.db.query<{ id: string }>(
    `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents, created_at)
     VALUES ($1, 'carol', 200, 20, 220, now() - make_interval(secs => $2)) RETURNING id`,
    [ctx.eventId, ageSec],
  );
  const orderId = rows[0]!.id;
  await ctx.db.query('INSERT INTO order_seats (order_id, event_id, seat_id) SELECT $1, $2, unnest($3::uuid[])', [
    orderId,
    ctx.eventId,
    seatIds,
  ]);
  await ctx.db.query(
    `INSERT INTO payments (order_id, provider, provider_ref, method, status, amount_cents) VALUES ($1, 'mock', $2, 'pm_card_visa', 'confirming', 220)`,
    [orderId, `mock_pi_${orderId}`],
  );
  return { orderId, seatIds };
}

describe('order lookup', () => {
  it('checkout returns an order token, and the order with its tickets can be read with it', async () => {
    const seatIds = await firstSeats(ctx, 2);
    const { res, retry } = await buy(seatIds);
    expect(res.statusCode).toBe(201);
    const { orderId, orderToken } = res.json();
    expect(orderToken).toEqual(expect.any(String));

    const order = await lookup(orderId, orderToken);
    expect(order.statusCode).toBe(200);
    const body = order.json();
    expect(body).toMatchObject({
      orderId,
      eventId: ctx.eventId,
      status: 'paid',
      totalCents: expect.any(Number),
      ticketsPending: false,
      ticketsFailed: false,
    });
    expect(body.seats.map((s: { id: string }) => s.id).sort()).toEqual([...seatIds].sort());
    expect(body.seats[0]).toMatchObject({ section: expect.any(String), row: expect.any(String), number: expect.any(Number) });
    expect(body.tickets).toHaveLength(2);
    expect(ctx.services.tickets.verify(body.tickets[0].code)).toMatchObject({ o: orderId });

    // A retry of the same checkout request gets a token too.
    const again = await retry();
    expect(again.statusCode).toBe(201);
    expect(again.json().orderToken).toEqual(expect.any(String));
  });

  it('a declined checkout returns a token, and the lookup shows the failure reason', async () => {
    const { res } = await buy(await firstSeats(ctx, 1), 'pm_card_chargeDeclined');
    expect(res.statusCode).toBe(402);
    const { orderId, orderToken } = res.json();
    const body = (await lookup(orderId, orderToken)).json();
    expect(body).toMatchObject({ status: 'failed', failureReason: expect.any(String), tickets: [] });
  });

  it("rejects a missing token, an access pass, and another order's token", async () => {
    const first = await buy(await firstSeats(ctx, 1));
    const second = await buy(await firstSeats(ctx, 1, 1));
    const orderId = first.res.json().orderId;
    expect((await lookup(orderId)).statusCode).toBe(401);
    expect((await lookup(orderId, first.accessToken)).statusCode).toBe(401);
    expect((await lookup(orderId, second.res.json().orderToken)).statusCode).toBe(403);
    expect((await lookup('not-a-uuid', first.res.json().orderToken)).statusCode).toBe(400);
  });

  it('reading a stale pending order settles it first, inline, and issues its tickets', async () => {
    const { orderId, seatIds } = await stalePending(100);
    const token = await ctx.services.tokens.issueOrder(orderId);
    const body = (await lookup(orderId, token)).json();
    expect(body).toMatchObject({ status: 'paid', ticketsPending: false });
    expect(body.tickets).toHaveLength(seatIds.length);
    expect(await ctx.services.holds.soldCount(ctx.eventId)).toBe(seatIds.length);
  });

  it('a read that finds another worker issuing the tickets waits for them, rather than answering "pending" a moment early', async () => {
    const drain = ctx.services.outbox.drain.bind(ctx.services.outbox);
    // Checkout's background worker claims the ticket row at once and takes 200 ms to finish it.
    const kick = vi.spyOn(ctx.services.outbox, 'kick').mockImplementation((id) => {
      void ctx.db.query(`UPDATE outbox SET available_at = now() + interval '60 seconds', attempts = attempts + 1 WHERE aggregate_id = $1 AND processed_at IS NULL`, [id]).then(() =>
        setTimeout(() => void ctx.db.query(`UPDATE outbox SET available_at = now(), attempts = attempts - 1 WHERE aggregate_id = $1 AND processed_at IS NULL`, [id]).then(() => drain({ aggregateId: id })), 200),
      );
    });
    try {
      const seatIds = await firstSeats(ctx, 2);
      const { res } = await buy(seatIds);
      expect(kick).toHaveBeenCalled();
      const body = (await lookup(res.json().orderId, res.json().orderToken)).json();
      expect(body).toMatchObject({ status: 'paid', ticketsPending: false });
      expect(body.tickets).toHaveLength(2);
    } finally {
      kick.mockRestore();
    }
  });

  it('settling a stale order on a read issues its tickets in that read, never racing a background worker for them', async () => {
    // A background worker that claims the order's ticket row and is still busy with it: had the read started one, its own
    // drain would find the row taken and answer "tickets pending".
    const kick = vi.spyOn(ctx.services.outbox, 'kick').mockImplementation((id) => {
      void ctx.db.query(`UPDATE outbox SET available_at = now() + interval '30 seconds', attempts = attempts + 1 WHERE aggregate_id = $1 AND processed_at IS NULL`, [id]);
    });
    try {
      const { orderId, seatIds } = await stalePending(100);
      const token = await ctx.services.tokens.issueOrder(orderId);
      const body = (await lookup(orderId, token)).json();
      expect(body).toMatchObject({ status: 'paid', ticketsPending: false });
      expect(body.tickets).toHaveLength(seatIds.length);
      expect(kick).not.toHaveBeenCalled();
    } finally {
      kick.mockRestore();
    }
  });

  it('a recent pending order, or one another request is already settling, is answered as pending without asking the provider', async () => {
    const retrieve = vi.spyOn(ctx.services.payments, 'retrieve');
    try {
      const fresh = await stalePending(5);
      expect((await lookup(fresh.orderId, await ctx.services.tokens.issueOrder(fresh.orderId))).json()).toMatchObject({
        status: 'pending',
      });
      expect(retrieve).not.toHaveBeenCalled();

      await ctx.db.query('DELETE FROM orders WHERE id = $1', [fresh.orderId]);
      const stale = await stalePending(100);
      const token = await ctx.services.tokens.issueOrder(stale.orderId);
      await ctx.redis.set(`order:{${stale.orderId}}:settle`, '1', 'PX', 10_000);
      expect((await lookup(stale.orderId, token)).json()).toMatchObject({ status: 'pending' });
      expect(retrieve).not.toHaveBeenCalled();
    } finally {
      retrieve.mockRestore();
    }
  });

  it('a paid order whose tickets are not issued yet says so, and a parked outbox row says they failed', async () => {
    const { res } = await buy(await firstSeats(ctx, 1));
    const { orderId, orderToken } = res.json();
    await expect.poll(async () => (await ctx.db.query('SELECT 1 FROM tickets WHERE order_id = $1', [orderId])).rowCount).toBe(1);
    await ctx.db.query('DELETE FROM tickets WHERE order_id = $1', [orderId]);

    // Another worker holds the row's lease: still coming.
    await ctx.db.query(
      `UPDATE outbox SET processed_at = NULL, available_at = now() + interval '60 seconds' WHERE aggregate_id = $1`,
      [orderId],
    );
    expect((await lookup(orderId, orderToken)).json()).toMatchObject({ tickets: [], ticketsPending: true, ticketsFailed: false });

    // Parked after too many failures.
    await ctx.db.query(`UPDATE outbox SET attempts = 10, available_at = now() WHERE aggregate_id = $1`, [orderId]);
    expect((await lookup(orderId, orderToken)).json()).toMatchObject({ tickets: [], ticketsPending: false, ticketsFailed: true });
  });
});
