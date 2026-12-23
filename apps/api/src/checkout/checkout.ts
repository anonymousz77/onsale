import type { Db } from '../db/pool.js';
import { withTx } from '../db/pool.js';
import type { SeatHolds } from '../holds/seatHolds.js';
import type { WaitingRoom } from '../queue/waitingRoom.js';
import type { PaymentProvider } from '../payments/provider.js';
import { AppError, isCheckViolation, isUniqueViolation } from '../lib/errors.js';
import { limitReached, remainingSeats } from './limits.js';
import type { Metrics } from '../lib/metrics.js';
import { hashRequest, type IdempotencyStore, type StoredResponse } from './idempotency.js';
import { priceSeats } from './pricing.js';
import { transition, type Effects } from './transition.js';
import type { Outbox } from '../outbox/outbox.js';
import { insertPayment, saveReference, startConfirming } from '../payments/paymentsRepo.js';
import type { ChargeResult, PaymentRecord } from '../payments/provider.js';

/** Extra time holds get while payment is in flight, so they can't expire mid-charge. */
const PAYMENT_GRACE_SEC = 120;

export interface CheckoutInput {
  eventId: string;
  session: string;
  idempotencyKey: string;
  /** The seats the buyer believes they are paying for. Must all be held by this session. */
  seatIds: string[];
  paymentMethod: string;
  /** The buyer's user id; null or absent for the crowd simulator's bots, which have no account. */
  userId?: string | null;
}

export interface CheckoutDeps {
  db: Db;
  holds: SeatHolds;
  room: WaitingRoom;
  payments: PaymentProvider;
  idempotency: IdempotencyStore;
  metrics: Metrics;
  /** Issues tickets and other side effects after a status change; optional in narrow test setups. */
  outbox?: Pick<Outbox, 'kick'>;
}

/**
 * Checkout, in the order that keeps money and inventory consistent:
 *
 *  1. Claim the idempotency key           → retries can never double-charge
 *  2. Verify + extend the Redis holds      → fast rejection, holds can't lapse mid-payment
 *  3. INSERT order + order_seats (pending) and link the idempotency key, in one transaction
 *                                          → UNIQUE(seat_id) is the hard no-oversell guarantee
 *  4. Charge, keyed by order id            → provider-side idempotency as well
 *  5. Mark paid / failed, settle Redis     → seats become sold, or return to the buyer's cart
 *
 * If the process dies between 3 and 5, the order stays 'pending' and the
 * reconciler settles it by asking the payment provider what actually happened.
 */
export async function checkout(deps: CheckoutDeps, input: CheckoutInput): Promise<StoredResponse> {
  const { db, holds, idempotency, metrics } = deps;
  const { eventId, session, idempotencyKey, paymentMethod } = input;
  const userId = input.userId ?? null;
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

    let payment!: PaymentRecord;
    try {
      orderId = await withTx(db, async (tx) => {
        if (userId) {
          // A guest gets their row on their first order (docs/design/accounts.md, section 3.2).
          await tx.query('INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING', [userId]);
          // The first lock this transaction takes: two orders by one person run one after
          // the other, and the CHECK refuses the one that would pass the limit (section 5).
          await tx.query(
            `INSERT INTO event_purchase_totals (event_id, user_id, seats) VALUES ($1, $2, $3)
             ON CONFLICT (event_id, user_id) DO UPDATE SET seats = event_purchase_totals.seats + EXCLUDED.seats`,
            [eventId, userId, seatIds.length],
          );
        }
        const { rows } = await tx.query<{ id: string }>(
          `INSERT INTO orders (event_id, session_id, user_id, subtotal_cents, fees_cents, total_cents)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [eventId, session, userId, price.subtotalCents, price.feesCents, price.totalCents],
        );
        const id = rows[0]!.id;
        await tx.query(`INSERT INTO order_seats (order_id, event_id, seat_id) SELECT $1, $2, unnest($3::uuid[])`, [
          id,
          eventId,
          seatIds,
        ]);
        await idempotency.attachOrder(session, idempotencyKey, id, tx);
        payment = await insertPayment(tx, {
          orderId: id,
          provider: deps.payments.name,
          method: paymentMethod,
          amountCents: price.totalCents,
        });
        return id;
      });
    } catch (err) {
      if (userId && isCheckViolation(err, 'purchase_limit')) {
        throw limitReached(await remainingSeats(db, eventId, userId));
      }
      if (isUniqueViolation(err)) {
        metrics.checkouts.inc({ result: 'conflict' });
        throw new AppError(409, 'seats_unavailable', 'One or more of your seats were just purchased by someone else.');
      }
      throw err;
    }

    // Create without charging, save the reference, then confirm (docs/design/payments.md).
    // A crash between any two steps leaves a pending order the reconciler can finish.
    const { reference } = await deps.payments.create(payment);
    await saveReference(db, orderId, reference);

    let charge: ChargeResult;
    const confirming = await startConfirming(db, orderId);
    if (confirming) {
      charge = await deps.payments.confirm({ ...payment, providerRef: reference, status: 'confirming' });
    } else {
      // The reconciler claimed this payment as never confirmed and is canceling it, so it
      // must not be confirmed now. Fail the order (whoever wins, the outcome is the same).
      charge = { status: 'declined', reason: 'Payment was canceled' };
    }
    const id = orderId;

    // Only the caller whose status change wins does the follow-up work. If another
    // path (the reconciler) settled the order first, answer with what it decided.
    // The money may have moved at this point, so a momentarily busy pool or Redis must
    // not turn a charged order into an error: retry the settle a couple of times first.
    const won = await retrySettle(() =>
      charge.status === 'succeeded'
        ? markPaid(deps, { orderId: id, reference: charge.reference })
        : markFailed(deps, { orderId: id, reason: charge.reason, paymentStatus: confirming ? 'failed' : 'canceled' }),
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
  const { rows } = await db.query<{ status: string; provider_ref: string | null; failure_reason: string | null }>(
    'SELECT o.status, p.provider_ref, o.failure_reason FROM orders o LEFT JOIN payments p ON p.order_id = o.id WHERE o.id = $1',
    [orderId],
  );
  const o = rows[0];
  if (o?.status === 'paid') return { status: 'paid', reference: o.provider_ref ?? '' };
  if (o?.status === 'failed') return { status: 'failed', reason: o.failure_reason ?? 'Payment failed' };
  // Still pending means the status change itself did not happen; let the caller treat it as unknown.
  throw new Error(`order ${orderId} is still pending after a lost status change`);
}

/**
 * pending → paid, through transition(). Returns false, and does nothing else, if the
 * order was no longer pending (another instance or the reconciler settled it first).
 * Redis changes only after the commit, and only for the winner.
 */
export async function markPaid(
  deps: Pick<CheckoutDeps, 'db' | 'holds' | 'room' | 'metrics' | 'outbox'>,
  o: { orderId: string; reference: string },
): Promise<boolean> {
  const effects = await withTx(deps.db, (tx) =>
    transition(tx, o.orderId, 'pending', 'paid', { paymentStatus: 'succeeded', paymentRef: o.reference }),
  );
  if (!effects) return false;
  await applyEffects(deps, effects);
  return true;
}

/**
 * pending → failed, through transition(). The status changes first; only if that wins
 * are the order's seats released. Returns false, and changes nothing, if the order was
 * no longer pending: a paid order's seats and sold set are never touched.
 */
export async function markFailed(
  deps: Pick<CheckoutDeps, 'db' | 'holds' | 'outbox'>,
  o: { orderId: string; reason: string; paymentStatus?: 'failed' | 'canceled' },
): Promise<boolean> {
  const effects = await withTx(deps.db, (tx) =>
    transition(tx, o.orderId, 'pending', 'failed', { reason: o.reason, paymentStatus: o.paymentStatus ?? 'failed' }),
  );
  if (!effects) return false;
  await applyEffects(deps, effects);
  return true;
}

/**
 * Redis side of a committed status change. For paid: the seats become sold and the
 * buyer's slot goes to the next person in line after a short grace. For failed: the
 * seats are unmarked; the buyer's holds stay, so they can retry with another card.
 */
export async function applyEffects(
  deps: Partial<Pick<CheckoutDeps, 'room' | 'metrics' | 'outbox'>> & Pick<CheckoutDeps, 'holds'>,
  e: Effects,
) {
  deps.outbox?.kick(e.orderId); // in the background: issue tickets now rather than at the next maintenance run
  if (e.status === 'paid') {
    await deps.holds.commitSold(e.eventId, e.session, e.seatIds);
    await deps.room?.release(e.eventId, e.session, 60);
    deps.metrics?.ticketsSold.inc(e.seatIds.length);
  } else {
    await deps.holds.unmarkSold(e.eventId, e.seatIds);
  }
}
