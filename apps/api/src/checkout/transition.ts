import type { Tx } from '../db/pool.js';

export type OrderStatus = 'pending' | 'paid' | 'failed';
export type PaymentStatus = 'succeeded' | 'failed' | 'canceled';

/** The only status changes there are. Nothing leaves paid or failed (refunds are out of scope). */
const ALLOWED: ReadonlySet<string> = new Set(['pending>paid', 'pending>failed']);

/** What the winner of a status change does after its transaction commits. */
export interface Effects {
  orderId: string;
  status: 'paid' | 'failed';
  eventId: string;
  session: string;
  seatIds: string[];
  subtotalCents: number;
  feesCents: number;
  totalCents: number;
  reason: string | null;
  paymentRef: string | null;
}

/**
 * The one way an order changes status (docs/design/payments.md, section 3). Inside the
 * caller's transaction it changes the status only if it is still `from`, then records
 * the change, the matching payment status and an outbox row, and for a failure frees
 * the order's seats. Returns null, having written nothing, when another path got there
 * first.
 *
 * It never commits and never touches Redis: the caller commits, then runs the returned
 * effects, so a caller that rolls back leaves Redis exactly as it was.
 */
export async function transition(
  tx: Tx,
  orderId: string,
  from: OrderStatus,
  to: OrderStatus,
  opts: { reason?: string; paymentStatus: PaymentStatus; paymentRef?: string },
): Promise<Effects | null> {
  if (!ALLOWED.has(`${from}>${to}`)) throw new Error(`Order status change ${from} → ${to} is not allowed`);
  const reason = opts.reason ?? null;

  const { rows } = await tx.query<{
    event_id: string;
    session_id: string;
    user_id: string | null;
    subtotal_cents: number;
    fees_cents: number;
    total_cents: number;
  }>(
    `UPDATE orders
        SET status = $3, failure_reason = $4, updated_at = now()
      WHERE id = $1 AND status = $2
      RETURNING event_id, session_id, user_id, subtotal_cents, fees_cents, total_cents`,
    [orderId, from, to, to === 'failed' ? reason : null],
  );
  const order = rows[0];
  if (!order) return null;

  const payment = await tx.query<{ provider_ref: string | null }>(
    `UPDATE payments SET status = $2, provider_ref = COALESCE(provider_ref, $3), updated_at = now()
      WHERE order_id = $1 RETURNING provider_ref`,
    [orderId, opts.paymentStatus, opts.paymentRef ?? null],
  );
  await tx.query('INSERT INTO order_events (order_id, from_status, to_status, reason) VALUES ($1, $2, $3, $4)', [
    orderId,
    from,
    to,
    reason,
  ]);
  await tx.query(`INSERT INTO outbox (topic, aggregate_id, payload) VALUES ($1, $2, $3)`, [
    `order.${to}`,
    orderId,
    JSON.stringify({ orderId, eventId: order.event_id }),
  ]);
  // A failure gives the seats back to the buyer's allowance, before order_seats goes, so it
  // takes the totals lock after the order's, in the same order as checkout (accounts.md, section 5).
  if (to === 'failed' && order.user_id) {
    await tx.query(
      `UPDATE event_purchase_totals
          SET seats = GREATEST(seats - (SELECT count(*)::int FROM order_seats WHERE order_id = $1), 0)
        WHERE event_id = $2 AND user_id = $3`,
      [orderId, order.event_id, order.user_id],
    );
  }
  // A failure frees the seats' unique slots; the buyer's Redis holds stay, so they can retry.
  const seats =
    to === 'failed'
      ? await tx.query<{ seat_id: string }>('DELETE FROM order_seats WHERE order_id = $1 RETURNING seat_id', [orderId])
      : await tx.query<{ seat_id: string }>('SELECT seat_id FROM order_seats WHERE order_id = $1', [orderId]);

  return {
    orderId,
    status: to as 'paid' | 'failed',
    eventId: order.event_id,
    session: order.session_id,
    seatIds: seats.rows.map((r) => r.seat_id),
    subtotalCents: order.subtotal_cents,
    feesCents: order.fees_cents,
    totalCents: order.total_cents,
    reason,
    paymentRef: opts.paymentRef ?? payment.rows[0]?.provider_ref ?? null,
  };
}
