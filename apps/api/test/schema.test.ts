import { readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertSchemaCurrent, SCHEMA_VERSION } from '../src/db/migrate.js';
import { setup, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());

describe('boot schema check', () => {
  it('SCHEMA_VERSION names the newest migration file', async () => {
    const dir = fileURLToPath(new URL('../migrations', import.meta.url));
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
    expect(SCHEMA_VERSION).toBe(files.at(-1));
  });

  it('passes on a migrated database and fails fast when the newest migration is missing', async () => {
    await expect(assertSchemaCurrent(ctx.db)).resolves.toBeUndefined();
    const { rows } = await ctx.db.query('DELETE FROM schema_migrations WHERE name = $1 RETURNING applied_at', [SCHEMA_VERSION]);
    try {
      await expect(assertSchemaCurrent(ctx.db)).rejects.toThrow(/behind.*npm run release/s);
    } finally {
      await ctx.db.query('INSERT INTO schema_migrations (name, applied_at) VALUES ($1, $2)', [
        SCHEMA_VERSION,
        rows[0].applied_at,
      ]);
    }
  });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- ad hoc SQL rows in tests
type Query = (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;

describe('payments schema (migration 002)', () => {
  /** Run statements in a transaction that is always rolled back, so tests leave no rows. */
  async function inRollback<T>(fn: (q: Query) => Promise<T>) {
    const client = await ctx.db.connect();
    await client.query('BEGIN');
    try {
      return await fn((sql, params) => client.query(sql, params as unknown[]));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  }
  const newOrder = (q: Query, eventId: string) =>
    q(
      `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 's', 100, 10, 110) RETURNING id`,
      [eventId],
    ).then((r) => r.rows[0].id as string);

  it('a seat can be in only one order, even if a caller passes the wrong event id', async () => {
    await inRollback(async (q) => {
      const seat = (await q('SELECT id FROM seats WHERE event_id = $1 LIMIT 1', [ctx.eventId])).rows[0].id;
      const other = (
        await q(
          `INSERT INTO events (slug, name, venue, starts_at, onsale_at) VALUES ('other', 'o', 'v', now(), now()) RETURNING id`,
        )
      ).rows[0].id;
      const a = await newOrder(q, ctx.eventId);
      const b = await newOrder(q, other);
      await q('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [a, ctx.eventId, seat]);
      await expect(
        q('INSERT INTO order_seats (order_id, event_id, seat_id) VALUES ($1, $2, $3)', [b, other, seat]),
      ).rejects.toMatchObject({
        code: '23505',
      });
    });
  });

  it('rejects an order whose total is not subtotal plus fees', async () => {
    await inRollback(async (q) => {
      await expect(
        q(`INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents) VALUES ($1, 's', 100, 10, 111)`, [
          ctx.eventId,
        ]),
      ).rejects.toMatchObject({ code: '23514' });
    });
  });

  it('has payments, order events, webhook dedupe, an outbox and tickets with their defaults', async () => {
    await inRollback(async (q) => {
      const order = await newOrder(q, ctx.eventId);
      await q(
        `INSERT INTO payments (order_id, provider, method, status, amount_cents) VALUES ($1, 'mock', 'pm_card_visa', 'created', 110)`,
        [order],
      );
      await expect(q(`UPDATE payments SET status = 'bogus' WHERE order_id = $1`, [order])).rejects.toMatchObject({
        code: '23514',
      });
    });
    await inRollback(async (q) => {
      const order = await newOrder(q, ctx.eventId);
      await q(`INSERT INTO order_events (order_id, from_status, to_status, reason) VALUES ($1, 'pending', 'paid', 'test')`, [
        order,
      ]);
      await q(`INSERT INTO webhook_events (provider, event_id) VALUES ('stripe', 'evt_1')`);
      await expect(q(`INSERT INTO webhook_events (provider, event_id) VALUES ('stripe', 'evt_1')`)).rejects.toMatchObject({
        code: '23505',
      });
    });
    await inRollback(async (q) => {
      const order = await newOrder(q, ctx.eventId);
      const seat = (await q('SELECT id FROM seats WHERE event_id = $1 LIMIT 1', [ctx.eventId])).rows[0].id;
      const box = (
        await q(
          `INSERT INTO outbox (topic, aggregate_id, payload) VALUES ('order.paid', $1, '{}') RETURNING attempts, available_at <= now() AS due`,
          [order],
        )
      ).rows[0];
      expect(box).toEqual({ attempts: 0, due: true });
      await q(`INSERT INTO tickets (order_id, seat_id, code) VALUES ($1, $2, 'c1')`, [order, seat]);
      await expect(q(`INSERT INTO tickets (order_id, seat_id, code) VALUES ($1, $2, 'c2')`, [order, seat])).rejects.toMatchObject(
        { code: '23505' },
      );
    });
  });

  it('deleting an order removes its payment, events and tickets', async () => {
    await inRollback(async (q) => {
      const order = await newOrder(q, ctx.eventId);
      const seat = (await q('SELECT id FROM seats WHERE event_id = $1 LIMIT 1', [ctx.eventId])).rows[0].id;
      await q(
        `INSERT INTO payments (order_id, provider, method, status, amount_cents) VALUES ($1, 'mock', 'm', 'created', 110)`,
        [order],
      );
      await q(`INSERT INTO order_events (order_id, from_status, to_status) VALUES ($1, 'pending', 'paid')`, [order]);
      await q(`INSERT INTO tickets (order_id, seat_id, code) VALUES ($1, $2, 'c')`, [order, seat]);
      await q('DELETE FROM orders WHERE id = $1', [order]);
      const left = await q(
        `SELECT (SELECT count(*) FROM payments WHERE order_id = $1)::int + (SELECT count(*) FROM order_events WHERE order_id = $1)::int
              + (SELECT count(*) FROM tickets WHERE order_id = $1)::int AS n`,
        [order],
      );
      expect(left.rows[0].n).toBe(0);
    });
  });
});
