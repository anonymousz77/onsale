import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkout, markFailed } from '../src/checkout/checkout.js';
import { reconcilePending } from '../src/checkout/reconciler.js';
import { IdempotencyStore } from '../src/checkout/idempotency.js';
import { startMaintenance } from '../src/maintenance.js';
import type Stripe from 'stripe';
import { StripePaymentProvider, type ChargeResult, type PaymentProvider, type PaymentRecord } from '../src/payments/provider.js';
import { admitDirectly, firstSeats, reset, setup, type TestContext } from './helpers.js';

/** A provider we can make crash mid-charge, to exercise the reconciler. */
class ControllablePayments implements PaymentProvider {
  readonly name = 'controllable';
  failNext = false;
  readonly charged = new Map<string, ChargeResult>();
  async create(p: PaymentRecord) {
    return { reference: `pi_${p.orderId}` };
  }
  async confirm(p: PaymentRecord & { providerRef: string }): Promise<ChargeResult> {
    const prior = this.charged.get(p.orderId);
    if (prior) return prior;
    const result: ChargeResult =
      p.method === 'pm_card_chargeDeclined'
        ? { status: 'declined', reason: 'Your card was declined.' }
        : { status: 'succeeded', reference: p.providerRef };
    this.charged.set(p.orderId, result);
    if (this.failNext) {
      this.failNext = false;
      throw new Error('socket hang up'); // money moved, but we never heard back
    }
    return result;
  }
  async retrieve(p: PaymentRecord) {
    return this.charged.get(p.orderId) ?? { status: 'unconfirmed' as const };
  }
  async cancel(p: PaymentRecord): Promise<'canceled' | 'not_found'> {
    return p.providerRef ? 'canceled' : 'not_found';
  }
}

let ctx: TestContext;
const payments = new ControllablePayments();

beforeAll(async () => {
  ctx = await setup({}, payments);
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await reset(ctx);
  payments.charged.clear();
});

const statusOf = (r: PromiseSettledResult<{ statusCode: number }>) =>
  r.status === 'fulfilled' ? r.value.statusCode : (r.reason as { statusCode?: number }).statusCode;

async function buy(session: string, seatIds: string[], opts: { key?: string; pm?: string; hold?: boolean } = {}) {
  if (opts.hold !== false) await ctx.services.holds.hold(ctx.eventId, session, seatIds);
  return checkout(ctx.services, {
    eventId: ctx.eventId,
    session,
    idempotencyKey: opts.key ?? randomUUID(),
    seatIds,
    paymentMethod: opts.pm ?? 'pm_card_visa',
  });
}

describe('checkout', () => {
  it('markFailed on a paid order changes nothing: seats and the sold set stay intact', async () => {
    const seats = await firstSeats(ctx, 2);
    await admitDirectly(ctx, 'alice');
    const res = await buy('alice', seats);
    expect(res.statusCode).toBe(201);
    const orderId = (res.body as { orderId: string }).orderId;

    // A late reconciler or a stale retry tries to fail an order that already won.
    const changed = await markFailed(ctx.services, { orderId, reason: 'late' });

    expect(changed).toBe(false);
    const { rows } = await ctx.db.query(
      'SELECT status, (SELECT count(*)::int FROM order_seats WHERE order_id = $1) AS seats FROM orders WHERE id = $1',
      [orderId],
    );
    expect(rows[0]).toEqual({ status: 'paid', seats: 2 });
    expect([...(await ctx.services.holds.states(ctx.eventId, seats)).values()]).toEqual(['sold', 'sold']);
  });

  it('if recording the order on the idempotency key fails, no order is left behind and the key can be retried', async () => {
    const seats = await firstSeats(ctx, 2);
    await admitDirectly(ctx, 'alice');
    await ctx.services.holds.hold(ctx.eventId, 'alice', seats);
    class FlakyAttach extends IdempotencyStore {
      override async attachOrder(): Promise<void> {
        throw new Error('connection reset while attaching the order');
      }
    }
    const input = {
      eventId: ctx.eventId,
      session: 'alice',
      idempotencyKey: randomUUID(),
      seatIds: seats,
      paymentMethod: 'pm_card_visa',
    };

    await expect(checkout({ ...ctx.services, idempotency: new FlakyAttach(ctx.db) }, input)).rejects.toThrow('attaching');

    const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM orders');
    expect(rows[0].n).toBe(0);
    const retry = await checkout(ctx.services, input);
    expect(retry.statusCode).toBe(201);
  });

  it('a charged order is still recorded as paid when the pool is briefly too busy to settle it', async () => {
    const seats = await firstSeats(ctx, 1);
    await admitDirectly(ctx, 'alice');
    await ctx.services.holds.hold(ctx.eventId, 'alice', seats);
    // The first connection after the charge (the one that would settle it) times out.
    let connects = 0;
    let failed = 0;
    const busyDb = Object.create(ctx.db) as typeof ctx.db;
    busyDb.query = ctx.db.query.bind(ctx.db) as typeof ctx.db.query; // only transactions go through connect below
    busyDb.connect = (() => {
      if (++connects === 2) {
        failed++;
        return Promise.reject(new Error('timeout exceeded when trying to connect'));
      }
      return ctx.db.connect();
    }) as typeof ctx.db.connect;
    const res = await checkout(
      { ...ctx.services, db: busyDb },
      { eventId: ctx.eventId, session: 'alice', idempotencyKey: randomUUID(), seatIds: seats, paymentMethod: 'pm_card_visa' },
    );
    expect(res.statusCode).toBe(201);
    expect(failed).toBe(1);
    const { rows } = await ctx.db.query('SELECT status FROM orders');
    expect(rows).toEqual([{ status: 'paid' }]);
  });

  it('sells held seats and marks them sold', async () => {
    const seats = await firstSeats(ctx, 2);
    await admitDirectly(ctx, 'alice');
    const res = await buy('alice', seats);
    expect(res.statusCode).toBe(201);
    expect(res.body).toMatchObject({ status: 'paid', seatIds: [...seats].sort() });
    expect(await ctx.services.events.salesSummary(ctx.eventId)).toMatchObject({ paidOrders: 1, ticketsSold: 2 });
    const states = await ctx.services.holds.states(ctx.eventId, seats);
    expect([...states.values()]).toEqual(['sold', 'sold']);
  });

  it('rejects seats the buyer does not hold', async () => {
    const [a, b] = await firstSeats(ctx, 2);
    await ctx.services.holds.hold(ctx.eventId, 'bob', [b!]);
    const res = await buy('alice', [a!, b!], { hold: false });
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({ error: { code: 'hold_expired' } });
  });

  it('a declined card keeps the seats held so the buyer can retry', async () => {
    const seats = await firstSeats(ctx, 2);
    const declined = await buy('alice', seats, { pm: 'pm_card_chargeDeclined' });
    expect(declined.statusCode).toBe(402);
    const states = await ctx.services.holds.states(ctx.eventId, seats, 'alice');
    expect([...states.values()]).toEqual(['mine', 'mine']);
    const retry = await buy('alice', seats, { hold: false });
    expect(retry.statusCode).toBe(201);
  });

  describe('idempotency', () => {
    it('replays the original response for a retried request — one order, one charge', async () => {
      const seats = await firstSeats(ctx, 2);
      const key = randomUUID();
      const first = await buy('alice', seats, { key });
      const retry = await buy('alice', seats, { key, hold: false });
      expect(retry).toEqual(first);
      const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM orders');
      expect(rows[0].n).toBe(1);
    });

    it('concurrent duplicates: one runs, the rest get 409 or the replay', async () => {
      const seats = await firstSeats(ctx, 2);
      await ctx.services.holds.hold(ctx.eventId, 'alice', seats);
      const key = randomUUID();
      const results = (await Promise.allSettled(Array.from({ length: 10 }, () => buy('alice', seats, { key, hold: false })))).map(
        statusOf,
      );
      expect(results.filter((c) => c === 201).length).toBeGreaterThanOrEqual(1);
      expect(results.every((c) => c === 201 || c === 409)).toBe(true);
      const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM orders');
      expect(rows[0].n).toBe(1);
    });

    it('rejects reuse of a key with a different body', async () => {
      const [a, b] = await firstSeats(ctx, 2);
      const key = randomUUID();
      await buy('alice', [a!], { key });
      await expect(buy('alice', [b!], { key })).rejects.toMatchObject({ statusCode: 422 });
    });
  });

  describe('no oversell', () => {
    it('300 concurrent buyers, 40 seats: every seat sold exactly once', async () => {
      const seats = await firstSeats(ctx, 40);
      const buyers = Array.from({ length: 300 }, (_, i) => `buyer_${i}`);

      await Promise.all(
        buyers.map(async (session) => {
          // Each buyer wants 1–4 random seats from the same small pool.
          const want = [...seats].sort(() => Math.random() - 0.5).slice(0, 1 + Math.floor(Math.random() * 4));
          const held = await ctx.services.holds.hold(ctx.eventId, session, want);
          if (held.ok) await buy(session, want, { hold: false });
        }),
      );

      const { rows } = await ctx.db.query(
        `SELECT os.seat_id, count(*)::int AS n FROM order_seats os JOIN orders o ON o.id = os.order_id
         WHERE o.status = 'paid' GROUP BY os.seat_id`,
      );
      expect(rows.every((r) => r.n === 1)).toBe(true);
      expect((await ctx.services.events.salesSummary(ctx.eventId)).oversold).toBe(0);
    });

    it('the database still refuses a double sale even if Redis is wrong', async () => {
      // Simulate a Redis failover that lost holds: the hold check wrongly passes for everyone.
      const [seat] = await firstSeats(ctx, 1);
      const brokenHolds = Object.assign(Object.create(ctx.services.holds), { verifyAndExtend: async () => [] });
      const deps = { ...ctx.services, holds: brokenHolds };
      const attempt = (session: string) =>
        checkout(deps, {
          eventId: ctx.eventId,
          session,
          idempotencyKey: randomUUID(),
          seatIds: [seat!],
          paymentMethod: 'pm_card_visa',
        });

      const results = (await Promise.allSettled(Array.from({ length: 20 }, (_, i) => attempt(`ghost_${i}`)))).map(statusOf);
      expect(results.filter((c) => c === 201)).toHaveLength(1);
      expect(results.filter((c) => c === 409)).toHaveLength(19);
      expect((await ctx.services.events.salesSummary(ctx.eventId)).ticketsSold).toBe(1);
    });
  });

  describe('reconciler', () => {
    it('settles an order whose payment succeeded but whose response was lost', async () => {
      const seats = await firstSeats(ctx, 2);
      const key = randomUUID();
      payments.failNext = true;
      await expect(buy('alice', seats, { key })).rejects.toThrow('socket hang up');

      const { rows } = await ctx.db.query(`SELECT status FROM orders`);
      expect(rows[0].status).toBe('pending'); // we don't know yet: that's the point

      // A client retry while unresolved is told to wait, not charged again.
      await expect(buy('alice', seats, { key, hold: false })).rejects.toMatchObject({ statusCode: 409 });

      await ctx.db.query(`UPDATE orders SET created_at = now() - interval '5 minutes'`);
      expect(await reconcilePending(ctx.services)).toMatchObject({ paid: 1 });

      // The retried request now replays the settled result.
      const replay = await buy('alice', seats, { key, hold: false });
      expect(replay.statusCode).toBe(201);
      expect(payments.charged.size).toBe(1);
    });

    it('settles a stale pending order on a quiet site, with no buyer traffic at all', async () => {
      const seats = await firstSeats(ctx, 1);
      payments.failNext = true;
      await expect(buy('alice', seats)).rejects.toThrow('socket hang up');
      await ctx.db.query(`UPDATE orders SET created_at = now() - interval '5 minutes'`);

      // Only the background loop runs: no HTTP requests, no simulator.
      const stop = startMaintenance(ctx.services, { intervalMs: 50, log: { info: () => undefined, error: () => undefined } });
      try {
        await expect
          .poll(async () => (await ctx.db.query('SELECT status FROM orders')).rows[0].status, { timeout: 5000 })
          .toBe('paid');
      } finally {
        await stop();
      }
    });

    it('stopping maintenance does not wait for a long reconcile run to finish every order', async () => {
      for (let i = 0; i < 3; i++) {
        const { rows } = await ctx.db.query<{ id: string }>(
          `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents, created_at)
           VALUES ($1, $2, 0, 0, 0, now() - interval '5 minutes') RETURNING id`,
          [ctx.eventId, `slow_${i}`],
        );
        await ctx.db.query(
          `INSERT INTO payments (order_id, provider, provider_ref, method, status, amount_cents) VALUES ($1, 'slow', $2, 'pm', 'confirming', 0)`,
          [rows[0]!.id, `pi_slow_${i}`],
        );
      }
      let lookups = 0;
      const slow: PaymentProvider = {
        name: 'slow',
        create: () => Promise.reject(new Error('not used')),
        confirm: () => Promise.reject(new Error('not used')),
        retrieve: async () => {
          lookups++;
          await new Promise((r) => setTimeout(r, 1000)); // a slow provider API
          return null;
        },
        cancel: async () => 'not_found',
      };
      const stop = startMaintenance(
        { ...ctx.services, payments: slow },
        { intervalMs: 20, log: { info: () => undefined, error: () => undefined } },
      );
      await expect.poll(() => lookups, { timeout: 2000 }).toBe(1);

      const started = Date.now();
      await stop();
      expect(Date.now() - started).toBeLessThan(1500); // finishes the order in hand, skips the rest
      expect(lookups).toBe(1);
    });
  });
});

describe('stripe outcomes', () => {
  it('a processing payment leaves the order pending, and giving up cancels it before failing the order', async () => {
    const seats = await firstSeats(ctx, 2);
    await admitDirectly(ctx, 'alice');
    await ctx.services.holds.hold(ctx.eventId, 'alice', seats);
    const canceled: string[] = [];
    const intent = { id: 'pi_processing_1', status: 'requires_confirmation', metadata: {} as Record<string, string> };
    const client = {
      paymentIntents: {
        create: async (params: { metadata: Record<string, string> }) => {
          intent.metadata = params.metadata;
          return intent;
        },
        confirm: async () => {
          intent.status = 'processing';
          return intent;
        },
        retrieve: async () => intent,
        cancel: async (id: string) => {
          canceled.push(id);
          intent.status = 'canceled';
          return intent;
        },
      },
    } as unknown as Stripe;
    const deps = { ...ctx.services, payments: new StripePaymentProvider('sk_test_stub', client) };
    const input = {
      eventId: ctx.eventId,
      session: 'alice',
      idempotencyKey: randomUUID(),
      seatIds: seats,
      paymentMethod: 'pm_card_visa',
    };

    await expect(checkout(deps, input)).rejects.toThrow(/processing/);
    const { rows: pending } = await ctx.db.query('SELECT id, status FROM orders');
    expect(pending).toEqual([{ id: intent.metadata.orderId, status: 'pending' }]);

    // Still processing 16 minutes later: the reconciler cancels before giving up.
    await ctx.db.query(`UPDATE orders SET created_at = now() - interval '16 minutes'`);
    expect(await reconcilePending(deps)).toMatchObject({ failed: 1 });
    expect(canceled).toEqual(['pi_processing_1']);
    const { rows: settled } = await ctx.db.query('SELECT status FROM orders');
    expect(settled).toEqual([{ status: 'failed' }]);
  });
});

describe('a key left in progress after its order settled elsewhere', () => {
  it('replays the settled order instead of answering "still processing" until the key expires', async () => {
    const { hashRequest } = await import('../src/checkout/idempotency.js');
    const { transition } = await import('../src/checkout/transition.js');
    const { withTx } = await import('../src/db/pool.js');
    const idem = ctx.services.idempotency;
    const seats = await firstSeats(ctx, 1);
    const hash = hashRequest({ seats });
    expect(await idem.begin('webhook_buyer', 'key-stuck-0001', hash)).toEqual({ kind: 'new' });

    // Checkout created the order, then died; a webhook settled it, but completing the key failed.
    const orderId = await withTx(ctx.db, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 'webhook_buyer', 100, 10, 110) RETURNING id`,
        [ctx.eventId],
      );
      await tx.query('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [
        rows[0]!.id,
        ctx.eventId,
        seats[0],
      ]);
      await tx.query(
        `INSERT INTO payments (order_id, provider, method, status, amount_cents) VALUES ($1, 'stripe', 'pm_card_visa', 'confirming', 110)`,
        [rows[0]!.id],
      );
      await idem.attachOrder('webhook_buyer', 'key-stuck-0001', rows[0]!.id, tx);
      return rows[0]!.id;
    });
    await withTx(ctx.db, (tx) =>
      transition(tx, orderId, 'pending', 'paid', { paymentStatus: 'succeeded', paymentRef: 'pi_hook' }),
    );

    const replay = await idem.begin('webhook_buyer', 'key-stuck-0001', hash);
    expect(replay).toMatchObject({
      kind: 'replay',
      response: {
        statusCode: 201,
        body: { orderId, status: 'paid', seatIds: [seats[0]], totalCents: 110, paymentReference: 'pi_hook' },
      },
    });
  });
});
