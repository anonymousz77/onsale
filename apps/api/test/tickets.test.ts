import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { transition } from '../src/checkout/transition.js';
import { withTx } from '../src/db/pool.js';
import { firstSeats, reset, setup, type TestContext } from './helpers.js';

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

/** A paid order with its tickets issued. */
async function ticket(): Promise<{ code: string; seatId: string }> {
  const seatIds = await firstSeats(ctx, 1);
  const orderId = await withTx(ctx.db, async (tx) => {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 's', 100, 10, 110) RETURNING id`,
      [ctx.eventId],
    );
    await tx.query('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [
      rows[0]!.id,
      ctx.eventId,
      seatIds[0],
    ]);
    await transition(tx, rows[0]!.id, 'pending', 'paid', { paymentStatus: 'succeeded', paymentRef: 'pi_t' });
    return rows[0]!.id;
  });
  await ctx.services.outbox.drain();
  const { rows } = await ctx.db.query<{ code: string }>('SELECT code FROM tickets WHERE order_id = $1', [orderId]);
  return { code: rows[0]!.code, seatId: seatIds[0]! };
}

const scan = (code: string, eventId = ctx.eventId) =>
  app.inject({ method: 'POST', url: '/tickets/verify', payload: { code, eventId } });

describe('entry check', () => {
  it('admits a ticket once, then rejects a second scan as already used', async () => {
    const { code, seatId } = await ticket();
    const first = await scan(code);
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      valid: true,
      seat: { id: seatId, section: expect.any(String), row: expect.any(String), number: expect.any(Number) },
    });

    const second = await scan(code);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toMatchObject({ code: 'already_used', firstScannedAt: expect.any(String) });
  });

  it('rejects a forged code, a ticket for another event, and a genuine code whose ticket no longer exists', async () => {
    const { code } = await ticket();
    const [body] = code.split('.');
    expect((await scan(`${body}.${'A'.repeat(86)}`)).statusCode).toBe(400);
    expect((await scan(code, randomUUID())).json().error.code).toBe('wrong_event');

    await ctx.db.query('DELETE FROM tickets');
    expect((await scan(code)).statusCode).toBe(404);
  });
});
