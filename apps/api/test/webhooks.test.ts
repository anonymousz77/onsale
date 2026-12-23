import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { checkout } from '../src/checkout/checkout.js';
import { StripePaymentProvider } from '../src/payments/provider.js';
import { admitDirectly, firstSeats, reset, setup, type TestContext } from './helpers.js';

const SECRET = 'whsec_test_secret';

/** Just enough of a Stripe client: confirm can be made to lose its response, or to run a hook first. */
function fakeStripe() {
  const intents = new Map<string, { id: string; status: string; metadata: Record<string, string> }>();
  const fake = {
    confirmMode: 'lose-response' as 'lose-response' | 'normal',
    beforeConfirmReturns: undefined as undefined | (() => Promise<void>),
    client: {
      paymentIntents: {
        create: async (params: { metadata: Record<string, string> }) => {
          const pi = { id: `pi_${intents.size + 1}`, status: 'requires_confirmation', metadata: params.metadata };
          intents.set(pi.id, pi);
          return pi;
        },
        confirm: async (id: string) => {
          const pi = intents.get(id)!;
          pi.status = 'succeeded';
          if (fake.beforeConfirmReturns) await fake.beforeConfirmReturns();
          if (fake.confirmMode === 'lose-response') throw new Error('socket hang up');
          return pi;
        },
        retrieve: async (id: string) => intents.get(id)!,
        cancel: async (id: string) => intents.get(id)!,
      },
    } as unknown as Stripe,
  };
  return fake;
}

let ctx: TestContext;
let app: FastifyInstance;
let stripe: ReturnType<typeof fakeStripe>;
let services: TestContext['services'];

beforeAll(async () => {
  ctx = await setup({ PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_test_stub', STRIPE_WEBHOOK_SECRET: SECRET });
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await reset(ctx);
  stripe = fakeStripe();
  services = { ...ctx.services, payments: new StripePaymentProvider('sk_test_stub', stripe.client) };
  app = await buildApp(services);
});
afterEach(() => app.close());

/** A checkout whose confirm moved the money but lost the response: a pending order with a saved reference. */
async function pendingOrder(): Promise<{ orderId: string; key: string; seatIds: string[] }> {
  const seatIds = await firstSeats(ctx, 2);
  await admitDirectly(ctx, 'alice');
  await ctx.services.holds.hold(ctx.eventId, 'alice', seatIds);
  const key = randomUUID();
  await expect(
    checkout(services, { eventId: ctx.eventId, session: 'alice', idempotencyKey: key, seatIds, paymentMethod: 'pm_card_visa' }),
  ).rejects.toThrow('socket hang up');
  const { rows } = await ctx.db.query<{ id: string }>('SELECT id FROM orders');
  return { orderId: rows[0]!.id, key, seatIds };
}

function deliver(
  type: string,
  intent: { id: string; metadata?: Record<string, string> },
  eventId = `evt_${randomUUID()}`,
  secret = SECRET,
) {
  const payload = JSON.stringify({
    id: eventId,
    object: 'event',
    type,
    data: { object: { object: 'payment_intent', ...intent } },
  });
  const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret });
  return app.inject({
    method: 'POST',
    url: '/webhooks/stripe',
    headers: { 'content-type': 'application/json', 'stripe-signature': signature },
    payload,
  });
}

const orderState = async () =>
  (await ctx.db.query('SELECT o.status AS order, p.status AS payment FROM orders o JOIN payments p ON p.order_id = o.id')).rows;

describe('Stripe webhooks', () => {
  it('a signed payment_intent.succeeded settles the order, sells the seats and completes the idempotency key', async () => {
    const { orderId, key, seatIds } = await pendingOrder();
    const res = await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } });
    expect(res.statusCode).toBe(200);
    expect(await orderState()).toEqual([{ order: 'paid', payment: 'succeeded' }]);
    expect(await ctx.services.holds.soldCount(ctx.eventId)).toBe(seatIds.length);

    const retry = await checkout(services, {
      eventId: ctx.eventId,
      session: 'alice',
      idempotencyKey: key,
      seatIds,
      paymentMethod: 'pm_card_visa',
    });
    expect(retry).toMatchObject({ statusCode: 201, body: { orderId, status: 'paid', paymentReference: 'pi_1' } });
  });

  it('a duplicate delivery does nothing', async () => {
    const { orderId } = await pendingOrder();
    const same = `evt_${randomUUID()}`; // dedupe rows outlive resets, so never reuse an id across runs
    expect((await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } }, same)).statusCode).toBe(200);
    expect((await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } }, same)).statusCode).toBe(200);
    const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM order_events');
    expect(rows[0].n).toBe(1);
  });

  it('a bad or missing signature returns 400 and changes nothing', async () => {
    const { orderId } = await pendingOrder();
    expect(
      (await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } }, 'evt_x', 'whsec_wrong')).statusCode,
    ).toBe(400);
    const unsigned = await app.inject({
      method: 'POST',
      url: '/webhooks/stripe',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(unsigned.statusCode).toBe(400);
    expect(await orderState()).toEqual([{ order: 'pending', payment: 'confirming' }]);
  });

  it('an event for an unknown order returns 200 and changes nothing', async () => {
    expect((await deliver('payment_intent.succeeded', { id: 'pi_nobody', metadata: { orderId: randomUUID() } })).statusCode).toBe(
      200,
    );
  });

  it('a failure after a success loses: the order stays paid', async () => {
    const { orderId } = await pendingOrder();
    await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } });
    expect((await deliver('payment_intent.payment_failed', { id: 'pi_1', metadata: { orderId } })).statusCode).toBe(200);
    expect(await orderState()).toEqual([{ order: 'paid', payment: 'succeeded' }]);
  });

  it("a webhook that settles first makes checkout's own transition lose, and checkout answers with the recorded outcome", async () => {
    const seatIds = await firstSeats(ctx, 1);
    await admitDirectly(ctx, 'bob');
    await ctx.services.holds.hold(ctx.eventId, 'bob', seatIds);
    stripe.confirmMode = 'normal';
    stripe.beforeConfirmReturns = async () => {
      const { rows } = await ctx.db.query<{ id: string }>('SELECT id FROM orders');
      expect((await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId: rows[0]!.id } })).statusCode).toBe(
        200,
      );
    };
    const res = await checkout(services, {
      eventId: ctx.eventId,
      session: 'bob',
      idempotencyKey: randomUUID(),
      seatIds,
      paymentMethod: 'pm_card_visa',
    });
    expect(res).toMatchObject({ statusCode: 201, body: { status: 'paid', paymentReference: 'pi_1' } });
    const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM order_events');
    expect(rows[0].n).toBe(1);
  });

  it('a failure inside the webhook transaction rolls everything back, leaves Redis alone and returns 500 so Stripe retries', async () => {
    const { orderId } = await pendingOrder();
    await app.close();
    // Every transaction's outbox insert fails, after the order's status has been changed.
    const db = Object.create(ctx.db) as typeof ctx.db;
    db.query = ctx.db.query.bind(ctx.db) as typeof ctx.db.query;
    db.connect = (async () => {
      const client = await ctx.db.connect();
      const query = client.query.bind(client);
      client.query = ((text: unknown, ...rest: unknown[]) =>
        typeof text === 'string' && text.includes('INSERT INTO outbox')
          ? Promise.reject(new Error('disk full'))
          : (query as (...a: unknown[]) => unknown)(text, ...rest)) as typeof client.query;
      const release = client.release.bind(client);
      client.release = ((err?: Error | boolean) => {
        client.query = query;
        client.release = release;
        return release(err);
      }) as typeof client.release;
      return client;
    }) as typeof ctx.db.connect;
    app = await buildApp({ ...services, db });

    const retryId = `evt_${randomUUID()}`;
    const res = await deliver('payment_intent.succeeded', { id: 'pi_1', metadata: { orderId } }, retryId);
    expect(res.statusCode).toBe(500);
    expect(await orderState()).toEqual([{ order: 'pending', payment: 'confirming' }]);
    expect(await ctx.services.holds.soldCount(ctx.eventId)).toBe(0);
    const { rows } = await ctx.db.query('SELECT count(*)::int AS n FROM webhook_events WHERE event_id = $1', [retryId]);
    expect(rows[0].n).toBe(0);
  });
});
