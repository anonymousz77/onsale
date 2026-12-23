import type Stripe from 'stripe';
import { withTx } from '../db/pool.js';
import { applyEffects, type CheckoutDeps } from '../checkout/checkout.js';
import { transition, type Effects } from '../checkout/transition.js';

export type WebhookOutcome = 'duplicate' | 'ignored' | 'settled' | 'already_settled';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Settle an order from a verified Stripe event (docs/design/payments.md, section 5).
 * The dedupe row and the status change commit together: if anything fails, both roll
 * back and the caller answers 500, so Stripe delivers the event again. Redis and the
 * idempotency key change only after the commit.
 */
export async function handleStripeEvent(
  deps: Pick<CheckoutDeps, 'db' | 'holds' | 'room' | 'metrics' | 'idempotency' | 'outbox'> & {
    log?: { error: (o: object, m: string) => void };
  },
  event: Stripe.Event,
): Promise<WebhookOutcome> {
  const target =
    event.type === 'payment_intent.succeeded'
      ? ({ to: 'paid', paymentStatus: 'succeeded' } as const)
      : event.type === 'payment_intent.payment_failed'
        ? ({ to: 'failed', paymentStatus: 'failed' } as const)
        : event.type === 'payment_intent.canceled'
          ? ({ to: 'failed', paymentStatus: 'canceled' } as const)
          : null;

  const result = await withTx(deps.db, async (tx): Promise<WebhookOutcome | Effects> => {
    const fresh = await tx.query(`INSERT INTO webhook_events (provider, event_id) VALUES ('stripe', $1) ON CONFLICT DO NOTHING`, [
      event.id,
    ]);
    if (fresh.rowCount === 0) return 'duplicate';
    if (!target) return 'ignored';

    const intent = event.data.object as Stripe.PaymentIntent;
    const metaOrder = intent.metadata?.orderId;
    const { rows } = await tx.query<{ order_id: string }>(
      'SELECT order_id FROM payments WHERE provider_ref = $1 OR order_id = $2::uuid LIMIT 1',
      [intent.id, metaOrder && UUID.test(metaOrder) ? metaOrder : null],
    );
    const orderId = rows[0]?.order_id;
    if (!orderId) return 'ignored'; // an order from before a reset, or not ours

    const reason = target.to === 'failed' ? (intent.last_payment_error?.message ?? `Payment ${target.paymentStatus}`) : undefined;
    const effects = await transition(tx, orderId, 'pending', target.to, {
      reason,
      paymentStatus: target.paymentStatus,
      paymentRef: intent.id,
    });
    return effects ?? 'already_settled';
  });
  if (typeof result === 'string') return result;

  // Committed. Each follow-up runs on its own; the idempotency key (Postgres) goes first.
  await deps.idempotency
    .completeByOrder(result.orderId, responseFor(result))
    .catch((err: unknown) => deps.log?.error({ err, orderId: result.orderId }, 'completing the idempotency key failed'));
  await applyEffects(deps, result).catch((err: unknown) =>
    deps.log?.error(
      { err, orderId: result.orderId },
      'applying Redis effects failed; Postgres is correct and the sold set reloads from it',
    ),
  );
  return 'settled';
}

/** The response a retried checkout request gets for an order settled elsewhere. */
export function responseFor(e: Effects) {
  return e.status === 'paid'
    ? {
        statusCode: 201,
        body: {
          orderId: e.orderId,
          status: 'paid',
          seatIds: e.seatIds,
          subtotalCents: e.subtotalCents,
          feesCents: e.feesCents,
          totalCents: e.totalCents,
          paymentReference: e.paymentRef,
        },
      }
    : { statusCode: 402, body: { error: { code: 'payment_declined', message: e.reason }, orderId: e.orderId, status: 'failed' } };
}
