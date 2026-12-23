import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTx } from '../src/db/pool.js';
import { transition } from '../src/checkout/transition.js';
import { resetEvent } from '../src/events/reset.js';
import { firstSeats, reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());
beforeEach(() => reset(ctx));

/** A pending order holding `n` seats, as checkout leaves it just before charging. */
async function pendingOrder(n = 2): Promise<{ orderId: string; seatIds: string[] }> {
  const seatIds = await firstSeats(ctx, n);
  const orderId = await withTx(ctx.db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 'sess', 200, 20, 220) RETURNING id`,
      [ctx.eventId],
    );
    await tx.query('INSERT INTO order_seats (order_id, event_id, seat_id) SELECT $1, $2, unnest($3::uuid[])', [
      rows[0]!.id,
      ctx.eventId,
      seatIds,
    ]);
    await tx.query(
      `INSERT INTO payments (order_id, provider, method, status, amount_cents) VALUES ($1, 'mock', 'pm_card_visa', 'confirming', 220)`,
      [rows[0]!.id],
    );
    return rows[0]!.id;
  });
  return { orderId, seatIds };
}

const counts = async (orderId: string) => {
  const { rows } = await ctx.db.query<{ events: number; outbox: number; status: string; payment: string; seats: number }>(
    `SELECT (SELECT count(*) FROM order_events WHERE order_id = $1)::int AS events,
            (SELECT count(*) FROM outbox WHERE aggregate_id = $1)::int AS outbox,
            (SELECT status::text FROM orders WHERE id = $1) AS status,
            (SELECT status FROM payments WHERE order_id = $1) AS payment,
            (SELECT count(*) FROM order_seats WHERE order_id = $1)::int AS seats`,
    [orderId],
  );
  return rows[0]!;
};

describe('transition', () => {
  it('an illegal change is rejected and leaves no event row', async () => {
    const { orderId } = await pendingOrder();
    await expect(
      withTx(ctx.db, (tx) => transition(tx, orderId, 'paid', 'failed', { reason: 'late', paymentStatus: 'failed' })),
    ).rejects.toThrow(/not allowed/);
    // From the wrong current status: the guarded update loses and writes nothing.
    await withTx(ctx.db, (tx) => transition(tx, orderId, 'pending', 'paid', { paymentStatus: 'succeeded' }));
    const lost = await withTx(ctx.db, (tx) =>
      transition(tx, orderId, 'pending', 'failed', { reason: 'late', paymentStatus: 'failed' }),
    );
    expect(lost).toBeNull();
    expect(await counts(orderId)).toEqual({ events: 1, outbox: 1, status: 'paid', payment: 'succeeded', seats: 2 });
  });

  it('a winning change writes its event, outbox row and payment status, and returns the effects', async () => {
    const { orderId, seatIds } = await pendingOrder();
    const effects = await withTx(ctx.db, (tx) =>
      transition(tx, orderId, 'pending', 'failed', { reason: 'declined', paymentStatus: 'failed' }),
    );
    expect(effects).toMatchObject({
      orderId,
      status: 'failed',
      eventId: ctx.eventId,
      session: 'sess',
      reason: 'declined',
      totalCents: 220,
    });
    expect([...effects!.seatIds].sort()).toEqual([...seatIds].sort());
    expect(await counts(orderId)).toEqual({ events: 1, outbox: 1, status: 'failed', payment: 'failed', seats: 0 });
    const { rows } = await ctx.db.query('SELECT topic, payload FROM outbox WHERE aggregate_id = $1', [orderId]);
    expect(rows[0]).toMatchObject({ topic: 'order.failed', payload: { orderId } });
  });

  it('a caller that rolls back leaves nothing behind and has run no Redis effects', async () => {
    const { orderId, seatIds } = await pendingOrder();
    await expect(
      withTx(ctx.db, async (tx) => {
        await transition(tx, orderId, 'pending', 'paid', { paymentStatus: 'succeeded' });
        throw new Error('later statement failed');
      }),
    ).rejects.toThrow('later statement failed');
    expect(await counts(orderId)).toEqual({ events: 0, outbox: 0, status: 'pending', payment: 'confirming', seats: 2 });
    expect(await ctx.services.holds.soldCount(ctx.eventId)).toBe(0);
    expect(seatIds).toHaveLength(2);
  });

  it('a demo reset removes the outbox rows of the orders it deletes', async () => {
    const { orderId } = await pendingOrder();
    await withTx(ctx.db, (tx) => transition(tx, orderId, 'pending', 'paid', { paymentStatus: 'succeeded' }));
    await resetEvent(ctx.services, ctx.eventId);
    expect(await counts(orderId)).toMatchObject({ events: 0, outbox: 0, status: null });
  });
});
