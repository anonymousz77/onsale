import type { Db, Tx } from '../db/pool.js';
import type { PaymentRecord } from './provider.js';

/** Every amount in this app is in US cents. */
export const CURRENCY = 'usd';

interface PaymentRow {
  order_id: string;
  provider_ref: string | null;
  method: string;
  status: PaymentRecord['status'];
  amount_cents: number;
}

const toRecord = (r: PaymentRow): PaymentRecord => ({
  orderId: r.order_id,
  providerRef: r.provider_ref,
  method: r.method,
  status: r.status,
  amountCents: r.amount_cents,
  currency: CURRENCY,
});

/** Written in the order's own transaction, so an order never exists without its payment row. */
export async function insertPayment(
  tx: Tx,
  p: { orderId: string; provider: string; method: string; amountCents: number },
): Promise<PaymentRecord> {
  await tx.query(`INSERT INTO payments (order_id, provider, method, status, amount_cents) VALUES ($1, $2, $3, 'created', $4)`, [
    p.orderId,
    p.provider,
    p.method,
    p.amountCents,
  ]);
  return {
    orderId: p.orderId,
    providerRef: null,
    method: p.method,
    status: 'created',
    amountCents: p.amountCents,
    currency: CURRENCY,
  };
}

export async function loadPayment(db: Db, orderId: string): Promise<PaymentRecord | null> {
  const { rows } = await db.query<PaymentRow>(
    'SELECT order_id, provider_ref, method, status, amount_cents FROM payments WHERE order_id = $1',
    [orderId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export async function saveReference(db: Db, orderId: string, reference: string): Promise<void> {
  await db.query('UPDATE payments SET provider_ref = $2, updated_at = now() WHERE order_id = $1', [orderId, reference]);
}

/**
 * created → confirming, only while the order is still pending. False means the
 * reconciler claimed the payment first (or the order was settled), so it must not be
 * confirmed.
 */
export async function startConfirming(db: Db, orderId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE payments SET status = 'confirming', updated_at = now()
      WHERE order_id = $1 AND status = 'created'
        AND EXISTS (SELECT 1 FROM orders WHERE id = $1 AND status = 'pending')`,
    [orderId],
  );
  return rowCount === 1;
}

/**
 * The reconciler's claim on a payment that was never confirmed: created → canceled.
 * False means checkout won its own created → confirming update first.
 */
export async function claimForCancel(db: Db, orderId: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE payments SET status = 'canceled', updated_at = now() WHERE order_id = $1 AND status = 'created'`,
    [orderId],
  );
  return rowCount === 1;
}
