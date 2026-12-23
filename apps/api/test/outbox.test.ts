import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkout } from '../src/checkout/checkout.js';
import { transition } from '../src/checkout/transition.js';
import { withTx } from '../src/db/pool.js';
import { runMaintenance } from '../src/maintenance.js';
import { TicketCodes } from '../src/tickets/codes.js';
import { admitDirectly, firstSeats, reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());
beforeEach(() => reset(ctx));

/** A paid order written straight through transition(), so nothing drains its outbox row behind our back. */
async function paidOrder(n = 2, offset = 0): Promise<{ orderId: string; seatIds: string[] }> {
  const seatIds = await firstSeats(ctx, n, offset);
  const orderId = await withTx(ctx.db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 's', 200, 20, 220) RETURNING id`,
      [ctx.eventId],
    );
    await tx.query('INSERT INTO order_seats (order_id, event_id, seat_id) SELECT $1, $2, unnest($3::uuid[])', [
      rows[0]!.id,
      ctx.eventId,
      seatIds,
    ]);
    await transition(tx, rows[0]!.id, 'pending', 'paid', { paymentStatus: 'succeeded', paymentRef: 'pi_x' });
    return rows[0]!.id;
  });
  return { orderId, seatIds };
}

const tickets = async (orderId: string) =>
  (await ctx.db.query<{ seat_id: string; code: string }>('SELECT seat_id, code FROM tickets WHERE order_id = $1', [orderId]))
    .rows;
const row = async (aggregateId: string) =>
  (
    await ctx.db.query<{ attempts: number; parked: boolean; done: boolean; last_error: string | null; later: boolean }>(
      `SELECT attempts, (processed_at IS NULL AND attempts >= 10) AS parked, processed_at IS NOT NULL AS done, last_error,
              available_at > now() AS later
         FROM outbox WHERE aggregate_id = $1 ORDER BY id LIMIT 1`,
      [aggregateId],
    )
  ).rows[0]!;

describe('outbox worker', () => {
  it('draining the same event twice issues the tickets once', async () => {
    const { orderId, seatIds } = await paidOrder();
    // A second copy of the same event, as if it had been written or delivered twice.
    await ctx.db.query(
      `INSERT INTO outbox (topic, aggregate_id, payload) SELECT topic, aggregate_id, payload FROM outbox WHERE aggregate_id = $1`,
      [orderId],
    );

    expect(await ctx.services.outbox.drain()).toMatchObject({ processed: 2 });
    expect(await ctx.services.outbox.drain()).toMatchObject({ processed: 0 });

    const issued = await tickets(orderId);
    expect(issued.map((t) => t.seat_id).sort()).toEqual([...seatIds].sort());
    for (const t of issued) {
      expect(ctx.services.tickets.verify(t.code)).toMatchObject({ o: orderId, s: t.seat_id, e: ctx.eventId });
    }
  });

  it('a failing handler backs off, then is parked after 10 attempts and never retried', async () => {
    const id = randomUUID();
    await ctx.db.query(`INSERT INTO outbox (topic, aggregate_id, payload) VALUES ('order.unknown', $1, '{}')`, [id]);

    expect(await ctx.services.outbox.drain()).toMatchObject({ failed: 1 });
    expect(await row(id)).toMatchObject({
      attempts: 1,
      later: true,
      done: false,
      last_error: expect.stringMatching(/order.unknown/),
    });

    for (let i = 2; i <= 10; i++) {
      await ctx.db.query('UPDATE outbox SET available_at = now() WHERE aggregate_id = $1', [id]);
      await ctx.services.outbox.drain();
    }
    expect(await row(id)).toMatchObject({ attempts: 10, parked: true, done: false });
    await ctx.db.query('UPDATE outbox SET available_at = now() WHERE aggregate_id = $1', [id]);
    expect(await ctx.services.outbox.drain()).toMatchObject({ processed: 0, failed: 0 });
    expect((await row(id)).attempts).toBe(10);
  });

  it('a row whose order is gone (a demo reset) is marked done', async () => {
    const id = randomUUID();
    await ctx.db.query(`INSERT INTO outbox (topic, aggregate_id, payload) VALUES ('order.paid', $1, '{}')`, [id]);
    expect(await ctx.services.outbox.drain()).toMatchObject({ processed: 1 });
    expect(await row(id)).toMatchObject({ done: true });
  });

  it('a row leased by another worker is skipped until its lease lapses', async () => {
    const { orderId } = await paidOrder(1);
    await ctx.db.query(`UPDATE outbox SET available_at = now() + interval '60 seconds', attempts = 1 WHERE aggregate_id = $1`, [
      orderId,
    ]);
    expect(await ctx.services.outbox.drain()).toMatchObject({ processed: 0 });
    expect(await tickets(orderId)).toHaveLength(0);
  });

  it('a paid checkout issues its tickets in the background, and maintenance drains anything left', async () => {
    const seatIds = await firstSeats(ctx, 2);
    await admitDirectly(ctx, 'alice');
    await ctx.services.holds.hold(ctx.eventId, 'alice', seatIds);
    const res = await checkout(ctx.services, {
      eventId: ctx.eventId,
      session: 'alice',
      idempotencyKey: randomUUID(),
      seatIds,
      paymentMethod: 'pm_card_visa',
    });
    const orderId = (res.body as { orderId: string }).orderId;
    await expect.poll(async () => (await tickets(orderId)).length, { timeout: 3000 }).toBe(2);

    const left = await paidOrder(1, 5);
    expect((await runMaintenance(ctx.services)).outbox).toMatchObject({ processed: 1 });
    expect(await tickets(left.orderId)).toHaveLength(1);
  });
});

describe('ticket codes', () => {
  const key = () => generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');

  it('verify what they signed, and reject a tampered payload or another key', () => {
    const codes = new TicketCodes(key());
    const code = codes.sign({ t: 't1', o: 'o1', s: 's1', e: 'e1' });
    expect(code.length).toBeLessThan(260); // fits a small QR code
    expect(codes.verify(code)).toEqual({ v: 1, t: 't1', o: 'o1', s: 's1', e: 'e1' });

    const [body, sig] = code.split('.');
    const forged = Buffer.from(JSON.stringify({ v: 1, t: 't1', o: 'o1', s: 's2', e: 'e1' })).toString('base64url');
    expect(codes.verify(`${forged}.${sig}`)).toBeNull();
    expect(new TicketCodes(key()).verify(code)).toBeNull();
    expect(codes.verify(`${body}`)).toBeNull();
    expect(codes.verify('not a code')).toBeNull();
  });
});

describe('a worker that dies during the last attempt', () => {
  it('leaves a row that is parked and reported once its lease runs out, not lost silently', async () => {
    const { orderId } = await paidOrder();
    // Claimed for the 10th time (attempts bumped, lease set), then the function was frozen.
    await ctx.db.query(`UPDATE outbox SET attempts = 10, available_at = now() + interval '60 seconds' WHERE aggregate_id = $1`, [
      orderId,
    ]);
    const { lookupOrder } = await import('../src/orders/lookup.js');

    // While the lease is live the attempt may still succeed: not failed yet.
    expect(await lookupOrder(ctx.services, orderId)).toMatchObject({ ticketsPending: true, ticketsFailed: false });

    await ctx.db.query(`UPDATE outbox SET available_at = now() - interval '1 second' WHERE aggregate_id = $1`, [orderId]);
    const before = (await ctx.services.metrics.outboxParked.get()).values[0]?.value ?? 0;
    expect(await ctx.services.outbox.drain()).toMatchObject({ parked: 1 });
    expect((await ctx.services.metrics.outboxParked.get()).values[0]?.value).toBe(before + 1);
    expect(await ctx.services.outbox.drain()).toMatchObject({ parked: 0 }); // reported once
    expect(await lookupOrder(ctx.services, orderId)).toMatchObject({ ticketsPending: false, ticketsFailed: true });
  });
});
