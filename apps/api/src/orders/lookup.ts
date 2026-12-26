import type { Redis } from 'ioredis';
import { reconcileOrder, STALE_AFTER_SEC, type ReconcileDeps } from '../checkout/reconciler.js';
import { AppError } from '../lib/errors.js';
import { keys } from '../lib/redis.js';
import type { Outbox } from '../outbox/outbox.js';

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
  /** The test card the buyer chose, for the receipt. */
  paymentMethod: string | null;
}

interface OrderRow {
  id: string;
  event_id: string;
  status: OrderView['status'];
  subtotal_cents: number;
  fees_cents: number;
  total_cents: number;
  failure_reason: string | null;
  payment_method: string | null;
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
      // Without the outbox: settling would start a background drain, and this read issues the tickets itself just
      // below. A background drain that claimed the row first would leave this read answering "tickets pending".
      const settled = await reconcileOrder({ ...deps, outbox: undefined }, { id: orderId, age_sec: order.age_sec, seat_ids: rows.map((r) => r.seat_id) })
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
      if (tickets.length < seats.length) tickets = await waitForWorker(deps, orderId, seats.length, tickets);
    }
    if (tickets.length < seats.length) {
      const { rows } = await deps.db.query<{ parked: boolean }>(
        `SELECT bool_or(available_at = 'infinity') AS parked FROM outbox
          WHERE aggregate_id = $1 AND topic = 'order.paid' AND processed_at IS NULL`,
        [orderId],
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
    paymentMethod: order.payment_method,
  };
}

async function load(deps: LookupDeps, orderId: string): Promise<OrderRow> {
  const { rows } = await deps.db.query<OrderRow>(
    `SELECT o.id, o.event_id, o.status, o.subtotal_cents, o.fees_cents, o.total_cents, o.failure_reason, o.created_at,
            p.method AS payment_method, EXTRACT(EPOCH FROM now() - o.created_at)::int AS age_sec
       FROM orders o LEFT JOIN payments p ON p.order_id = o.id WHERE o.id = $1`,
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

/** How long a read waits for another worker that is issuing this order's tickets right now (it takes tens of ms). */
const WORKER_WAIT_MS = 1000;
const WORKER_POLL_MS = 50;

/**
 * Checkout starts a background drain the moment an order is paid, so the buyer's first read often finds that worker
 * holding the ticket row. Rather than answer "pending" a moment before the tickets exist, wait for it, briefly: only
 * while a worker holds the row, and never longer than WORKER_WAIT_MS.
 */
async function waitForWorker(deps: LookupDeps, orderId: string, want: number, have: OrderView['tickets']): Promise<OrderView['tickets']> {
  let tickets = have;
  for (let waited = 0; waited < WORKER_WAIT_MS; waited += WORKER_POLL_MS) {
    const { rows } = await deps.db.query<{ held: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM outbox WHERE aggregate_id = $1 AND topic = 'order.paid' AND processed_at IS NULL
                         AND available_at > now() AND available_at <> 'infinity') AS held`,
      [orderId],
    );
    if (!rows[0]?.held) return loadTickets(deps, orderId);
    await new Promise((r) => setTimeout(r, WORKER_POLL_MS));
    tickets = await loadTickets(deps, orderId);
    if (tickets.length >= want) return tickets;
  }
  return tickets;
}
