import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServices } from '../src/buildApp.js';
import { resetEvent } from '../src/events/reset.js';
import { MockPaymentProvider } from '../src/payments/provider.js';
import { reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await setup({ MAX_ACTIVE_SESSIONS: '1000', ADMIT_RATE_PER_SEC: '1000' });
  await reset(ctx);
});
afterAll(() => ctx.close());

describe('crowd simulator', () => {
  it('a crowd larger than the venue sells it out exactly once, then leaves the line', async () => {
    const { services, eventId } = ctx;
    const capacity = (await services.events.seats(eventId)).seats.length;
    await services.simulator.spawn(eventId, 600);

    // Nothing drives admission from outside: the simulator's own polling must move the line.
    const deadline = Date.now() + 60_000;
    while (services.simulator.activeBots > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 250));
    }

    const sales = await services.events.salesSummary(eventId);
    expect(services.simulator.activeBots).toBe(0);
    expect(sales.oversold).toBe(0);
    expect(sales.ticketsSold).toBeGreaterThan(capacity * 0.9);
    expect(sales.pendingOrders).toBe(0);
  }, 70_000);
});

describe('crowd simulator across instances (serverless)', () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('another instance sees the running crowd, and a reset there stops it', async () => {
    await reset(ctx);
    const a = ctx.services;
    // A second set of services on the same Postgres and Redis: another function instance.
    const b = createServices(ctx.config, ctx.db, ctx.redis, { error: () => undefined }, new MockPaymentProvider(5));
    await a.simulator.spawn(ctx.eventId, 300);
    await sleep(300);

    expect(await b.simulator.isRunning(ctx.eventId)).toBe(true);
    expect((await b.stats.get(ctx.eventId)).simulator.activeBots).toBeGreaterThan(0);

    await sleep(900); // the first bots are buying
    await resetEvent(b, ctx.eventId); // b's in-memory crowd is empty: only Redis can tell a's bots
    await sleep(800); // checkouts already in flight at the reset may still land
    const settled = (await a.events.salesSummary(ctx.eventId)).ticketsSold;
    await sleep(2500);

    expect((await a.events.salesSummary(ctx.eventId)).ticketsSold).toBe(settled);
    expect(a.simulator.activeBots).toBe(0);
    expect(await b.simulator.isRunning(ctx.eventId)).toBe(false);
    b.simulator.stop();
  }, 20_000);
});
