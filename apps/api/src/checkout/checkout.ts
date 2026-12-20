import type { Db } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import type { SeatHolds } from '../holds/seatHolds.js';
import type { WaitingRoom } from '../queue/waitingRoom.js';
import type { PaymentProvider } from '../payments/provider.js';
import { AppError, isUniqueViolation } from '../lib/errors.js';
import type { Metrics } from '../lib/metrics.js';
import { hashRequest, type IdempotencyStore, type StoredResponse } from './idempotency.js';
import { priceSeats } from './pricing.js';

/** Extra time holds get while payment is in flight, so they can't expire mid-charge. */
const PAYMENT_GRACE_SEC = 120;

export interface CheckoutInput {
  eventId: string;
  session: string;
  idempotencyKey: string;
  /** The seats the buyer believes they are paying for. Must all be held by this session. */
  seatIds: string[];
  paymentMethod: string;
}

export interface CheckoutDeps {
  db: Db;
  holds: SeatHolds;
  room: WaitingRoom;
  payments: PaymentProvider;
  idempotency: IdempotencyStore;
  metrics: Metrics;
}

/**
 * Checkout, in the order that keeps money and inventory consistent:
 *
 *  1. Claim the idempotency key           → retries can never double-charge
 *  2. Verify + extend the Redis holds      → fast rejection, holds can't lapse mid-payment
 *  3. INSERT order + order_seats (pending) and link the idempotency key, in one transaction
 *                                          → UNIQUE(event_id, seat_id) is the hard no-oversell guarantee
 *  4. Charge, keyed by order id            → provider-side idempotency as well
 *  5. Mark paid / failed, settle Redis     → seats become sold, or return to the buyer's cart
 *
 * If the process dies between 3 and 5, the order stays 'pending' and the
 * reconciler settles it by asking the payment provider what actually happened.
 */
export async function checkout(deps: CheckoutDeps, input: CheckoutInput): Promise<StoredResponse> {
  const { db, holds, idempotency, metrics } = deps;
  const { eventId, session, idempotencyKey, paymentMethod } = input;
  const stop = metrics.checkoutDuration.startTimer();

  // Hash the request as sent (not server state), so a retry after success still matches and replays.
  const seatIds = [...new Set(input.seatIds)].sort();
  const requestHash = hashRequest({ eventId, seatIds, paymentMethod });

  const begun = await idempotency.begin(session, idempotencyKey, requestHash);
  if (begun.kind === 'replay') {
    metrics.checkouts.inc({ result: 'replayed' });
    return begun.response;
  }

  let orderId: string | null = null;
  try {
    if (seatIds.length === 0) throw new AppError(400, 'no_seats', 'Select at least one seat to check out.');

    const missing = await holds.verifyAndExtend(eventId, session, seatIds, PAYMENT_GRACE_SEC + 60);
    if (missing.length > 0) {
      throw new AppError(409, 'hold_expired', 'Some of your seats are no longer held.', { seatIds: missing });
    }

    const { rows: seats } = await db.query<{ id: string; price_cents: number }>(
      'SELECT id, price_cents FROM seats WHERE event_id = $1 AND id = ANY($2::uuid[])',
      [eventId, seatIds],
    );
    if (seats.length !== seatIds.length) throw new AppError(400, 'invalid_seats', 'One or more seats do not exist');
    const price = priceSeats(seats.map((s) => s.price_cents));

    try {
      orderId = await withTx(db, async (tx) => {
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO orders (event_id, session_id, subtotal_cents, fees_cents, total_cents)
           VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [eventId, session, price.subtotalCents, price.feesCents, price.totalCents],
        );
        const id = rows[0]!.id;
        await tx.query(
          `INSERT INTO order_seats (order_id, event_id, seat_id) SELECT $1, $2, unnest($3::uuid[])`,
          [id, eventId, seatIds],
        );
        await idempotency.attachOrder(session, idempotencyKey, id, tx);
        return id;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        metrics.checkouts.inc({ result: 'conflict' });
        throw new AppError(409, 'seats_unavailable', 'One or more of your seats were just purchased by someone else.');
      }
      throw err;
    }

    const charge = await deps.payments.charge({
      orderId,
      amountCents: price.totalCents,
      currency: 'usd',
      paymentMethod,
    });

    // Only the caller whose status change wins does the follow-up work. If another
    // path (the reconciler) settled the order first, answer with what it decided.
    // The money has moved at this point, so a momentarily busy pool or Redis must not
    // turn a charged order into an error: retry the settle a couple of times first.
    const won = await retrySettle(() =>
      charge.status === 'succeeded'
        ? markPaid(deps, { orderId: orderId!, eventId, session, seatIds, reference: charge.reference })
        : markFailed(deps, { orderId: orderId!, eventId, reason: charge.reason, seatIds }),
    );
    const settled = won
      ? charge.status === 'succeeded'
        ? { status: 'paid' as const, reference: charge.reference }
        : { status: 'failed' as const, reason: charge.reason }
      : await readSettled(db, orderId);

    let response: StoredResponse;
    if (settled.status === 'paid') {
      metrics.checkouts.inc({ result: 'paid' });
      response = {
        statusCode: 201,
        body: { orderId, status: 'paid', seatIds, ...price, paymentReference: settled.reference },
      };
    } else {
      metrics.checkouts.inc({ result: 'declined' });
      response = {
        statusCode: 402,
        body: { error: { code: 'payment_declined', message: settled.reason }, orderId, status: 'failed' },
      };
    }
    await idempotency.complete(session, idempotencyKey, response);
    return response;
  } catch (err) {
    if (err instanceof AppError) {
      const response = { statusCode: err.statusCode, body: { error: { code: err.code, message: err.message, ...err.details } } };
      if (orderId) await idempotency.complete(session, idempotencyKey, response);
      else await idempotency.abandon(session, idempotencyKey); // nothing irreversible happened; allow retry
      if (err.code !== 'seats_unavailable') metrics.checkouts.inc({ result: err.code });
      return response;
    }
    // Unknown failure. If an order exists, payment state is unknown: leave the key
    // in_progress and let the reconciler settle it. Otherwise free the key.
    if (!orderId) await idempotency.abandon(session, idempotencyKey).catch(() => undefined);
    metrics.checkouts.inc({ result: 'error' });
    throw err;
  } finally {
    stop();
  }
}

const SETTLE_RETRY_DELAYS_MS = [200, 800];

/**
 * Settling is safe to repeat: the status change only happens from 'pending', and an
 * attempt that lost (because an earlier attempt already won) reads back the outcome.
 */
async function retrySettle(settle: () => Promise<boolean>): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await settle();
    } catch (err) {
      const delay = SETTLE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined) throw err; // out of retries: the reconciler settles it later
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}

/** The outcome another path already recorded for an order this caller failed to settle. */
async function readSettled(
  db: Db,
  orderId: string,
): Promise<{ status: 'paid'; reference: string } | { status: 'failed'; reason: string }> {
  const { rows } = await db.query<{ status: string; payment_ref: string | null; failure_reason: string | null }>(
    'SELECT status, payment_ref, failure_reason FROM orders WHERE id = $1',
    [orderId],
  );
  const o = rows[0];
  if (o?.status === 'paid') return { status: 'paid', reference: o.payment_ref ?? '' };
  if (o?.status === 'failed') return { status: 'failed', reason: o.failure_reason ?? 'Payment failed' };
  // Still pending means the status change itself did not happen; let the caller treat it as unknown.
  throw new Error(`order ${orderId} is still pending after a lost status change`);
}

/**
 * pending → paid. Returns false, and does nothing else, if the order was no longer
 * pending (another instance or the reconciler settled it first).
 */
export async function markPaid(
  deps: Pick<CheckoutDeps, 'db' | 'holds' | 'room' | 'metrics'>,
  o: { orderId: string; eventId: string; session: string; seatIds: string[]; reference: string },
): Promise<boolean> {
  const { rowCount } = await deps.db.query(
    `UPDATE orders SET status = 'paid', payment_ref = $2, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING id`,
    [o.orderId, o.reference],
  );
  if (!rowCount) return false;
  await deps.holds.commitSold(o.eventId, o.session, o.seatIds);
  await deps.room.release(o.eventId, o.session, 60); // free the slot for the next person in line, after a short grace
  deps.metrics.ticketsSold.inc(o.seatIds.length);
  return true;
}

/**
 * pending → failed. The status changes first; only if that wins are the order's
 * seats released. Returns false, and changes nothing, if the order was no longer
 * pending: a paid order's seats and sold set are never touched.
 */
export async function markFailed(
  deps: Pick<CheckoutDeps, 'db' | 'holds'>,
  o: { orderId: string; eventId: string; reason: string; seatIds: string[] },
): Promise<boolean> {
  // Deleting order_seats frees the UNIQUE slots; the buyer's Redis holds are
  // still in place, so they can retry with another card without losing seats.
  const won = await withTx(deps.db, async (tx) => {
    const { rowCount } = await tx.query(
      `UPDATE orders SET status = 'failed', failure_reason = $2, updated_at = now() WHERE id = $1 AND status = 'pending' RETURNING id`,
      [o.orderId, o.reason],
    );
    if (!rowCount) return false;
    await tx.query('DELETE FROM order_seats WHERE order_id = $1', [o.orderId]);
    return true;
  });
  if (won) await deps.holds.unmarkSold(o.eventId, o.seatIds);
  return won;
}
