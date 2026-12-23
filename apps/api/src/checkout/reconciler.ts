import type { CheckoutDeps } from './checkout.js';
import { markFailed, markPaid } from './checkout.js';
import { claimForCancel, loadPayment, saveReference } from '../payments/paymentsRepo.js';
import type { PaymentRecord } from '../payments/provider.js';

/** Pending orders older than this are investigated. Normal checkouts settle in seconds. */
export const STALE_AFTER_SEC = 90;
/** If the payment is still undecided after this long, cancel it and fail the order. */
const GIVE_UP_AFTER_SEC = 15 * 60;

export type ReconcileDeps = Pick<CheckoutDeps, 'db' | 'holds' | 'room' | 'payments' | 'idempotency' | 'metrics' | 'outbox'>;
export type Outcome = 'paid' | 'failed' | 'unresolved';

interface PendingRow {
  id: string;
  age_sec: number;
  seat_ids: string[];
}

/**
 * Settles orders stuck in 'pending': the API crashed, the payment call timed out, or the
 * network dropped after the provider charged the card. The provider is the source of
 * truth for whether money moved; we converge our state to it (docs/design/payments.md,
 * section 4).
 */
export async function reconcilePending(
  deps: ReconcileDeps,
  { signal, log }: { signal?: AbortSignal; log?: { error: (o: object, m: string) => void } } = {},
): Promise<{ paid: number; failed: number; unresolved: number }> {
  const { rows } = await deps.db.query<PendingRow>(
    `SELECT o.id, EXTRACT(EPOCH FROM now() - o.created_at)::int AS age_sec,
            COALESCE(array_agg(os.seat_id::text) FILTER (WHERE os.seat_id IS NOT NULL), '{}') AS seat_ids
       FROM orders o LEFT JOIN order_seats os ON os.order_id = o.id
      WHERE o.status = 'pending' AND o.created_at < now() - make_interval(secs => $1)
      GROUP BY o.id
      ORDER BY o.created_at
      LIMIT 100`,
    [STALE_AFTER_SEC],
  );

  const tally = { paid: 0, failed: 0, unresolved: 0 };
  for (const o of rows) {
    if (signal?.aborted) break; // shutting down: leave the rest for the next run or instance
    try {
      tally[await reconcileOrder(deps, o)]++;
    } catch (err) {
      // One payment the provider can't answer for (a timeout, a deleted intent) must not
      // hold up every order behind it, or the outbox drain that runs after us.
      tally.unresolved++;
      log?.error({ orderId: o.id, err }, 'could not reconcile order; will retry next run');
    }
  }
  return tally;
}

/** Settle one pending order from its payment row. Safe to run anywhere, any number of times. */
export async function reconcileOrder(deps: ReconcileDeps, o: PendingRow): Promise<Outcome> {
  const giveUp = o.age_sec > GIVE_UP_AFTER_SEC;
  let payment = await loadPayment(deps.db, o.id);
  if (!payment) return reconcileLegacy(deps, o, giveUp);

  if (!payment.providerRef && payment.status === 'created') {
    // Crashed before the reference was saved. Replaying create with the same idempotency
    // key returns the PaymentIntent Stripe already made (or a new one if none was made).
    try {
      const { reference } = await deps.payments.create(payment);
      await saveReference(deps.db, o.id, reference);
      payment = { ...payment, providerRef: reference };
    } catch {
      // A saved error replays forever. Nothing confirms a payment without its reference,
      // so once we give up, claiming it is enough to fail the order safely.
      if (!giveUp) return 'unresolved';
      if (!(await claimForCancel(deps.db, o.id))) return 'unresolved';
      return fail(deps, o, 'Payment could not be confirmed', 'canceled');
    }
  }

  if (payment.status === 'created') {
    // Confirm never started. Claim the payment first, so a slow checkout can't start
    // confirming it after we cancel; if checkout won that race, look again next run.
    if (!(await claimForCancel(deps.db, o.id))) return 'unresolved';
    await deps.payments.cancel({ ...payment, status: 'canceled' }).catch(() => undefined);
    return fail(deps, o, 'Payment was never confirmed', 'canceled');
  }
  if (payment.status === 'canceled') {
    // Claimed by an earlier run that stopped before failing the order.
    return fail(deps, o, 'Payment was never confirmed', 'canceled');
  }

  const ref = payment.providerRef!;
  const result = await deps.payments.retrieve({ ...payment, providerRef: ref });
  if (result?.status === 'succeeded') return paid(deps, o, result.reference);
  if (result?.status === 'declined') return fail(deps, o, result.reason, 'failed');
  if (result?.status === 'unconfirmed' || giveUp) {
    // Make sure it can never succeed later; if the cancel fails (it just succeeded), look again.
    if (!(await cancelled(deps.payments, payment))) return 'unresolved';
    return fail(
      deps,
      o,
      result?.status === 'unconfirmed' ? 'Payment was never confirmed' : 'Payment could not be confirmed',
      'canceled',
    );
  }
  return 'unresolved';
}

/**
 * An order from before payments were recorded (migration 002). The old checkout charged in
 * one call and may have died before saving the result, so only a search by order id can
 * say whether money moved. Without a charge to find, the order fails at the give-up time.
 */
async function reconcileLegacy(deps: ReconcileDeps, o: PendingRow, giveUp: boolean): Promise<Outcome> {
  const found = deps.payments.findLegacy ? await deps.payments.findLegacy(o.id) : 'not_found';
  if (found === 'not_found') return giveUp ? fail(deps, o, 'Payment could not be confirmed', 'canceled') : 'unresolved';
  if (found?.status === 'succeeded') return paid(deps, o, found.reference);
  if (found?.status === 'declined') return fail(deps, o, found.reason, 'failed');
  return 'unresolved'; // still processing, or created but never confirmed: look again next run
}

async function paid(deps: ReconcileDeps, o: PendingRow, reference: string): Promise<Outcome> {
  if (!(await markPaid(deps, { orderId: o.id, reference }))) return 'unresolved';
  await deps.idempotency.completeByOrder(o.id, {
    statusCode: 201,
    body: { orderId: o.id, status: 'paid', seatIds: o.seat_ids, paymentReference: reference },
  });
  return 'paid';
}

async function fail(deps: ReconcileDeps, o: PendingRow, reason: string, paymentStatus: 'failed' | 'canceled'): Promise<Outcome> {
  if (!(await markFailed(deps, { orderId: o.id, reason, paymentStatus }))) return 'unresolved';
  await deps.idempotency.completeByOrder(o.id, {
    statusCode: 402,
    body: { error: { code: 'payment_declined', message: reason }, orderId: o.id, status: 'failed' },
  });
  return 'failed';
}

async function cancelled(payments: ReconcileDeps['payments'], payment: PaymentRecord): Promise<boolean> {
  try {
    await payments.cancel(payment); // 'canceled' or 'not_found': either way no payment can succeed
    return true;
  } catch {
    return false;
  }
}
