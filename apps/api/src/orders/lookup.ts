import type { Redis } from 'ioredis';
import { reconcileOrder, STALE_AFTER_SEC, type ReconcileDeps } from '../checkout/reconciler.js';
import { AppError } from '../lib/errors.js';
import { keys } from '../lib/redis.js';
import { MAX_ATTEMPTS, type Outbox } from '../outbox/outbox.js';

/** One settle attempt per order per window, however often the buyer refreshes. */
const SETTLE_GATE_MS = 10_000;

export interface OrderView {
  orderId: string;
  eventId: string;
  status: 'pending' | 'paid' | 'failed';
  seats: { id: string; section: string; row: string; number: number }[];
  subtotalCents: number;
  feesCents: number;
  totalCents: number;
  failureReason: string | null;
  createdAt: string;
  tickets: { seatId: string; code: string }[];
  /** Paid, but the tickets are still being issued. */
  ticketsPending: boolean;
  /** Paid, but issuing the tickets failed repeatedly and needs a person to look at it. */
  ticketsFailed: boolean;
}

interface OrderRow {
  id: string;
  event_id: string;
  status: OrderView['status'];
  subtotal_cents: number;
  fees_cents: number;
  total_cents: number;
  failure_reason: string | null;
  created_at: Date;
  age_sec: number;
}

export type LookupDeps = ReconcileDeps & { redis: Redis; outbox: Pick<Outbox, 'drain'> };

/**
 * An order and its tickets (docs/design/payments.md, section 7). A stale pending order is
 * settled here first, and a paid order's missing tickets are issued here, so the
 * confirmation page never depends on a background run having happened.
 */
export async function lookupOrder(deps: LookupDeps, orderId: string): Promise<OrderView> {
  let order = await load(deps, orderId);

  if (order.status === 'pending' && order.age_sec > STALE_AFTER_SEC) {
    const gate = await deps.redis.set(keys.orderSettle(orderId), '1', 'PX', SETTLE_GATE_MS, 'NX');
    if (gate === 'OK') {
      const { rows } = await deps.db.query<{ seat_id: string }>('SELECT seat_id FROM order_seats WHERE order_id = $1', [orderId]);
      // If the provider can't answer now, show the order as still pending rather than fail the page.
      const settled = await reconcileOrder(deps, { id: orderId, age_sec: order.age_sec, seat_ids: rows.map((r) => r.seat_id) })
        .then(() => true)
        .catch(() => false);
      if (settled) order = await load(deps, orderId);
    }
  }

  const { rows: seats } = await deps.db.query<OrderView['seats'][number]>(
    `SELECT s.id, s.section, s.row_label AS row, s.seat_number AS number
       FROM order_seats os JOIN seats s ON s.id = os.seat_id
      WHERE os.order_id = $1
      ORDER BY s.section, s.row_label, s.seat_number`,
    [orderId],
  );

  let tickets: OrderView['tickets'] = [];
  let ticketsPending = false;
  let ticketsFailed = false;
  if (order.status === 'paid') {
    tickets = await loadTickets(deps, orderId);
    if (tickets.length < seats.length) {
      // Orders paid before the outbox existed (migration 002) never got a row: add one.
      await deps.db.query(
        `INSERT INTO outbox (topic, aggregate_id, payload)
         SELECT 'order.paid', o.id, json_build_object('orderId', o.id, 'eventId', o.event_id)
           FROM orders o
          WHERE o.id = $1 AND o.status = 'paid'
            AND NOT EXISTS (SELECT 1 FROM outbox WHERE aggregate_id = o.id AND topic = 'order.paid')`,
        [orderId],
      );
      await deps.outbox.drain({ aggregateId: orderId });
      tickets = await loadTickets(deps, orderId);
    }
    if (tickets.length < seats.length) {
      const { rows } = await deps.db.query<{ parked: boolean }>(
        `SELECT bool_or(attempts >= $2) AS parked FROM outbox
          WHERE aggregate_id = $1 AND topic = 'order.paid' AND processed_at IS NULL`,
        [orderId, MAX_ATTEMPTS],
      );
      ticketsFailed = rows[0]?.parked === true;
      ticketsPending = !ticketsFailed;
    }
  }

  return {
    orderId,
    eventId: order.event_id,
    status: order.status,
    seats,
    subtotalCents: order.subtotal_cents,
    feesCents: order.fees_cents,
    totalCents: order.total_cents,
    failureReason: order.failure_reason,
    createdAt: order.created_at.toISOString(),
    tickets,
    ticketsPending,
    ticketsFailed,
  };
}

async function load(deps: LookupDeps, orderId: string): Promise<OrderRow> {
  const { rows } = await deps.db.query<OrderRow>(
    `SELECT id, event_id, status, subtotal_cents, fees_cents, total_cents, failure_reason, created_at,
            EXTRACT(EPOCH FROM now() - created_at)::int AS age_sec
       FROM orders WHERE id = $1`,
    [orderId],
  );
  if (!rows[0]) throw new AppError(404, 'order_not_found', 'This order no longer exists. The demo may have been reset.');
  return rows[0];
}

async function loadTickets(deps: LookupDeps, orderId: string): Promise<OrderView['tickets']> {
  const { rows } = await deps.db.query<{ seatId: string; code: string }>(
    'SELECT seat_id AS "seatId", code FROM tickets WHERE order_id = $1 ORDER BY seat_id',
    [orderId],
  );
  return rows;
}
