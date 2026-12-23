import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { checkout } from '../src/checkout/checkout.js';
import { reconcilePending } from '../src/checkout/reconciler.js';
import { StripePaymentProvider } from '../src/payments/provider.js';
import { admitDirectly, firstSeats, reset, setup, type TestContext } from './helpers.js';

interface Intent {
  id: string;
  status: string;
  amount: number;
  metadata: Record<string, string>;
  last_payment_error?: { message: string };
}

/**
 * A stand-in for the Stripe client with Stripe's idempotency behaviour: a create with a
 * key already seen returns the saved result (an error included) instead of a new intent.
 */
class FakeStripe {
  readonly intents = new Map<string, Intent>();
  readonly saved = new Map<string, Intent | Error>();
  readonly calls: string[] = [];
  createFails = false;
  /** Search is only for orders from before payments were recorded (they have no reference). */
  searchAllowed = false;
  /** What confirm does: settle normally, or move the money and then lose the response. */
  confirmMode: 'normal' | 'lose-response' | 'network-before' = 'normal';

  readonly client = {
    paymentIntents: {
      create: async (
        params: { amount: number; payment_method: string; metadata: Record<string, string> },
        opts: { idempotencyKey: string },
      ) => {
        this.calls.push(`create ${opts.idempotencyKey}`);
        const prior = this.saved.get(opts.idempotencyKey);
        if (prior instanceof Error) throw prior;
        if (prior) return prior;
        if (this.createFails) {
          const err = new Error('Internal server error (500)');
          this.saved.set(opts.idempotencyKey, err);
          throw err;
        }
        const intent: Intent = {
          id: `pi_${this.intents.size + 1}`,
          status: 'requires_confirmation',
          amount: params.amount,
          metadata: { ...params.metadata, pm: params.payment_method },
        };
        this.intents.set(intent.id, intent);
        this.saved.set(opts.idempotencyKey, intent);
        return intent;
      },
      confirm: async (id: string) => {
        this.calls.push(`confirm ${id}`);
        const intent = this.intents.get(id)!;
        if (this.confirmMode === 'network-before') throw new Error('socket hang up');
        if (intent.metadata.pm === 'pm_card_chargeDeclined') {
          intent.status = 'requires_payment_method';
          intent.last_payment_error = { message: 'Your card was declined.' };
          throw new Stripe.errors.StripeCardError({ message: 'Your card was declined.', type: 'card_error' });
        }
        intent.status = 'succeeded';
        if (this.confirmMode === 'lose-response') throw new Error('socket hang up');
        return intent;
      },
      retrieve: async (id: string) => {
        this.calls.push(`retrieve ${id}`);
        return this.intents.get(id)!;
      },
      cancel: async (id: string) => {
        this.calls.push(`cancel ${id}`);
        const intent = this.intents.get(id)!;
        if (intent.status === 'succeeded') throw new Error('This PaymentIntent has already succeeded and cannot be canceled');
        intent.status = 'canceled';
        return intent;
      },
      search: async ({ query }: { query: string }) => {
        if (!this.searchAllowed) throw new Error('Search must not be used: it lags behind recent writes');
        const orderId = /metadata\['orderId'\]:'([^']+)'/.exec(query)?.[1];
        return { data: [...this.intents.values()].filter((i) => i.metadata.orderId === orderId) };
      },
    },
  };
}

let ctx: TestContext;
let stripe: FakeStripe;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await reset(ctx);
  stripe = new FakeStripe();
});

function deps(overrides: Partial<TestContext['services']> = {}) {
  return {
    ...ctx.services,
    payments: new StripePaymentProvider('sk_test_stub', stripe.client as unknown as Stripe),
    ...overrides,
  };
}

/** A db whose first query containing `marker` fails, as if the process died right there. */
function crashOn(marker: string) {
  let crashed = false;
  const db = Object.create(ctx.db) as typeof ctx.db;
  db.query = ((text: unknown, ...rest: unknown[]) => {
    if (!crashed && typeof text === 'string' && text.includes(marker)) {
      crashed = true;
      return Promise.reject(new Error(`process died before: ${marker}`));
    }
    return (ctx.db.query as (...a: unknown[]) => unknown)(text, ...rest);
  }) as typeof ctx.db.query;
  return db;
}

async function attempt(d: ReturnType<typeof deps>, pm = 'pm_card_visa', key = randomUUID()) {
  const seats = await firstSeats(ctx, 2);
  await admitDirectly(ctx, 'alice');
  await ctx.services.holds.hold(ctx.eventId, 'alice', seats);
  const input = { eventId: ctx.eventId, session: 'alice', idempotencyKey: key, seatIds: seats, paymentMethod: pm };
  return { input, result: checkout(d, input) };
}

const state = async () =>
  (
    await ctx.db.query<{ order: string; payment: string; ref: string | null }>(
      'SELECT o.status AS order, p.status AS payment, p.provider_ref AS ref FROM orders o JOIN payments p ON p.order_id = o.id',
    )
  ).rows;

const age = (minutes: number) => ctx.db.query(`UPDATE orders SET created_at = now() - make_interval(mins => $1)`, [minutes]);

describe('charging with Stripe: create, save the reference, confirm', () => {
  it('a normal checkout creates without confirming, saves the reference, then confirms', async () => {
    const { result } = await attempt(deps());
    expect((await result).statusCode).toBe(201);
    expect(stripe.calls.filter((c) => !c.startsWith('retrieve'))).toEqual([
      expect.stringMatching(/^create order-/),
      'confirm pi_1',
    ]);
    expect(await state()).toEqual([{ order: 'paid', payment: 'succeeded', ref: 'pi_1' }]);
  });

  it('a crash after create, before confirming: the reconciler claims the payment, cancels it and fails the order', async () => {
    const { result } = await attempt(deps({ db: crashOn("SET status = 'confirming'") }));
    await expect(result).rejects.toThrow(/process died/);
    expect(await state()).toEqual([{ order: 'pending', payment: 'created', ref: 'pi_1' }]);

    await age(2);
    expect(await reconcilePending(deps())).toMatchObject({ failed: 1 });
    expect(stripe.intents.get('pi_1')!.status).toBe('canceled');
    expect(stripe.calls).not.toContain('confirm pi_1');
    expect(await state()).toEqual([{ order: 'failed', payment: 'canceled', ref: 'pi_1' }]);
  });

  it('a crash after the confirming update, before confirm: retrieve says requires_confirmation, so cancel and fail', async () => {
    stripe.confirmMode = 'network-before';
    const { result } = await attempt(deps());
    await expect(result).rejects.toThrow(/socket hang up/);
    expect(await state()).toEqual([{ order: 'pending', payment: 'confirming', ref: 'pi_1' }]);

    await age(2);
    expect(await reconcilePending(deps())).toMatchObject({ failed: 1 });
    expect(stripe.calls).toContain('retrieve pi_1');
    expect(await state()).toEqual([{ order: 'failed', payment: 'canceled', ref: 'pi_1' }]);
  });

  it('a confirm whose response was lost after the money moved is settled as paid through retrieve, and the retry replays it', async () => {
    stripe.confirmMode = 'lose-response';
    const key = randomUUID();
    const { input, result } = await attempt(deps(), 'pm_card_visa', key);
    await expect(result).rejects.toThrow(/socket hang up/);

    await age(2);
    expect(await reconcilePending(deps())).toMatchObject({ paid: 1 });
    expect(await state()).toEqual([{ order: 'paid', payment: 'succeeded', ref: 'pi_1' }]);
    const replay = await checkout(deps(), input);
    expect(replay).toMatchObject({ statusCode: 201, body: { paymentReference: 'pi_1' } });
  });

  it('a crash before the reference is saved: replaying create with the same key finds the same intent', async () => {
    const { result } = await attempt(deps({ db: crashOn('SET provider_ref') }));
    await expect(result).rejects.toThrow(/process died/);
    expect(await state()).toEqual([{ order: 'pending', payment: 'created', ref: null }]);

    await age(2);
    expect(await reconcilePending(deps())).toMatchObject({ failed: 1 });
    expect(stripe.intents.size).toBe(1); // no second PaymentIntent
    expect(stripe.calls.filter((c) => c.startsWith('create'))).toHaveLength(2);
    expect(await state()).toEqual([{ order: 'failed', payment: 'canceled', ref: 'pi_1' }]);
  });

  it('a create that failed with a saved 500 stays pending until the give-up, then fails', async () => {
    stripe.createFails = true;
    const { result } = await attempt(deps());
    await expect(result).rejects.toThrow(/500/);

    await age(2);
    expect(await reconcilePending(deps())).toMatchObject({ unresolved: 1 });
    expect(await state()).toEqual([{ order: 'pending', payment: 'created', ref: null }]);

    await age(16);
    expect(await reconcilePending(deps())).toMatchObject({ failed: 1 });
    expect(await state()).toEqual([{ order: 'failed', payment: 'canceled', ref: null }]);
  });

  it('a declined card fails the order and records the decline', async () => {
    const { result } = await attempt(deps(), 'pm_card_chargeDeclined');
    expect(await result).toMatchObject({ statusCode: 402 });
    expect(await state()).toEqual([{ order: 'failed', payment: 'failed', ref: 'pi_1' }]);
  });

  it("the reconciler's claim on a created payment makes a slow checkout stop without confirming", async () => {
    // Run the reconciler's claim at the exact moment checkout tries to start confirming.
    const db = Object.create(ctx.db) as typeof ctx.db;
    db.query = (async (text: unknown, ...rest: unknown[]) => {
      if (typeof text === 'string' && text.includes("SET status = 'confirming'")) {
        await ctx.db.query(`UPDATE payments SET status = 'canceled' WHERE status = 'created'`);
      }
      return (ctx.db.query as (...a: unknown[]) => unknown)(text, ...rest);
    }) as typeof ctx.db.query;
    const { result } = await attempt(deps({ db }));
    expect(await result).toMatchObject({ statusCode: 402 });
    expect(stripe.calls.some((c) => c.startsWith('confirm'))).toBe(false);
    expect((await state())[0]).toMatchObject({ order: 'failed', payment: 'canceled' });
  });
});

describe('the mock provider on serverless', () => {
  it('answers from the payment record alone, so another instance gives the same answer', async () => {
    const { MockPaymentProvider } = await import('../src/payments/provider.js');
    const record = { orderId: 'o1', providerRef: 'mock_pi_o1', method: 'pm_card_visa', amountCents: 100, currency: 'usd' };
    const a = new MockPaymentProvider(0);
    const b = new MockPaymentProvider(0);
    expect(await a.confirm({ ...record, status: 'confirming' })).toEqual({ status: 'succeeded', reference: 'mock_pi_o1' });
    expect(await b.retrieve({ ...record, status: 'confirming' })).toEqual({ status: 'succeeded', reference: 'mock_pi_o1' });
    expect(await b.retrieve({ ...record, status: 'created' })).toEqual({ status: 'unconfirmed' });
    await expect(b.confirm({ ...record, status: 'canceled' })).rejects.toThrow(/not confirming/);
    await expect(b.cancel({ ...record, status: 'succeeded' })).rejects.toThrow(/already succeeded/);
  });
});

describe('reconciling many orders', () => {
  /** Two lost-response checkouts (money moved, response lost): pi_1 is alice's, the older one. */
  async function twoStuckOrders() {
    stripe.confirmMode = 'lose-response';
    const seats = await firstSeats(ctx, 4);
    for (const [i, who] of ['alice', 'bob'].entries()) {
      const mine = seats.slice(i * 2, i * 2 + 2);
      await admitDirectly(ctx, who);
      await ctx.services.holds.hold(ctx.eventId, who, mine);
      const input = {
        eventId: ctx.eventId,
        session: who,
        idempotencyKey: randomUUID(),
        seatIds: mine,
        paymentMethod: 'pm_card_visa',
      };
      await expect(checkout(deps(), input)).rejects.toThrow(/socket hang up/);
    }
    await age(2);
    await ctx.db.query(
      `UPDATE orders SET created_at = created_at - interval '1 minute'
        WHERE id = (SELECT order_id FROM payments WHERE provider_ref = 'pi_1')`,
    );
    const retrieve = stripe.client.paymentIntents.retrieve;
    stripe.client.paymentIntents.retrieve = async (id: string) => {
      if (id === 'pi_1') throw new Error('No such payment_intent: pi_1');
      return retrieve(id);
    };
  }

  it('one payment that cannot be looked up does not stop the others from settling', async () => {
    await twoStuckOrders();
    expect(await reconcilePending(deps())).toEqual({ paid: 1, failed: 0, unresolved: 1 });
  });

  it('maintenance still drains the outbox when a payment cannot be looked up', async () => {
    await twoStuckOrders();
    const { runMaintenance } = await import('../src/maintenance.js');
    const result = await runMaintenance(deps() as unknown as Parameters<typeof runMaintenance>[0]);
    expect(result).toMatchObject({ reconciled: { paid: 1, unresolved: 1 }, outbox: expect.any(Object) });
  });
});

describe('orders from before payments were recorded', () => {
  /** A pending order as the old checkout left it: no payments row, charged (or not) in one call. */
  async function legacyOrder(intentStatus?: string) {
    const seats = await firstSeats(ctx, 1);
    const { rows } = await ctx.db.query<{ id: string }>(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents, created_at)
       VALUES ($1, 'legacy', 100, 10, 110, now() - interval '20 minutes') RETURNING id`,
      [ctx.eventId],
    );
    const orderId = rows[0]!.id;
    await ctx.db.query('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [
      orderId,
      ctx.eventId,
      seats[0],
    ]);
    if (intentStatus) stripe.intents.set('pi_old', { id: 'pi_old', status: intentStatus, amount: 110, metadata: { orderId } });
    stripe.searchAllowed = true;
    return orderId;
  }
  const status = async (id: string) => (await ctx.db.query('SELECT status FROM orders WHERE id = $1', [id])).rows[0].status;

  it('is settled as paid when the old charge went through, even after the give-up time', async () => {
    const id = await legacyOrder('succeeded');
    expect(await reconcilePending(deps())).toMatchObject({ paid: 1 });
    expect(await status(id)).toBe('paid');
  });

  it('is failed when no charge was ever made', async () => {
    const id = await legacyOrder();
    expect(await reconcilePending(deps())).toMatchObject({ failed: 1 });
    expect(await status(id)).toBe('failed');
  });

  it('gets its tickets when it was already paid before the outbox existed', async () => {
    const id = await legacyOrder('succeeded');
    await ctx.db.query(`UPDATE orders SET status = 'paid', payment_ref = 'pi_old' WHERE id = $1`, [id]);
    const { lookupOrder } = await import('../src/orders/lookup.js');
    const view = await lookupOrder(deps(), id);
    expect(view).toMatchObject({ status: 'paid', ticketsPending: false, ticketsFailed: false });
    expect(view.tickets).toHaveLength(1);
  });
});
