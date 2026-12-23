import { createHash } from 'node:crypto';
import type { Db, Tx } from '../db/pool.js';
import { AppError } from '../lib/errors.js';

export interface StoredResponse {
  statusCode: number;
  body: unknown;
}

export type BeginResult = { kind: 'new' } | { kind: 'replay'; response: StoredResponse };

export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(stableStringify(payload)).digest('hex');
}

/**
 * Stripe-style idempotency keys.
 *  - First request with a key claims it ('in_progress').
 *  - A retry with the same key + same body replays the stored response.
 *  - Same key + different body is a client bug → 422.
 *  - A retry while the first is still running → 409 (client should back off and retry).
 */
export class IdempotencyStore {
  constructor(private readonly db: Db) {}

  async begin(session: string, key: string, requestHash: string): Promise<BeginResult> {
    const inserted = await this.db.query(
      `INSERT INTO idempotency_keys (key, session_id, request_hash, status)
       VALUES ($1, $2, $3, 'in_progress') ON CONFLICT DO NOTHING`,
      [key, session, requestHash],
    );
    if (inserted.rowCount === 1) return { kind: 'new' };

    const { rows } = await this.db.query<{
      request_hash: string;
      status: string;
      response_code: number | null;
      response_body: unknown;
      order_id: string | null;
    }>(
      'SELECT request_hash, status, response_code, response_body, order_id FROM idempotency_keys WHERE key = $1 AND session_id = $2',
      [key, session],
    );
    const row = rows[0];
    if (!row) throw new AppError(409, 'idempotency_conflict', 'Idempotency key state changed, retry the request');
    if (row.request_hash !== requestHash) {
      throw new AppError(422, 'idempotency_key_reused', 'This Idempotency-Key was already used with a different request body');
    }
    if (row.status === 'in_progress') {
      // Its order may have been settled elsewhere (a webhook, the reconciler) by something
      // that then failed to complete this key. Answer from the order, and complete it now.
      const settled = row.order_id ? await this.settledResponse(row.order_id) : null;
      if (!settled) {
        throw new AppError(409, 'request_in_progress', 'A request with this Idempotency-Key is still being processed');
      }
      await this.completeByOrder(row.order_id!, settled);
      return { kind: 'replay', response: settled };
    }
    return { kind: 'replay', response: { statusCode: row.response_code!, body: row.response_body } };
  }

  /**
   * Record which order this key created. Pass the order's transaction so the order,
   * its seats and this link commit together: a key is never left in progress
   * without an order, and an order never exists without its key.
   */
  async attachOrder(session: string, key: string, orderId: string, q: Db | Tx = this.db): Promise<void> {
    await q.query('UPDATE idempotency_keys SET order_id = $3 WHERE key = $1 AND session_id = $2', [key, session, orderId]);
  }

  async complete(session: string, key: string, response: StoredResponse): Promise<void> {
    await this.db.query(
      `UPDATE idempotency_keys SET status = 'completed', response_code = $3, response_body = $4
       WHERE key = $1 AND session_id = $2`,
      [key, session, response.statusCode, JSON.stringify(response.body)],
    );
  }

  /** Release a key whose request failed before doing anything irreversible, so the client may retry. */
  async abandon(session: string, key: string): Promise<void> {
    await this.db.query(`DELETE FROM idempotency_keys WHERE key = $1 AND session_id = $2 AND order_id IS NULL`, [key, session]);
  }

  async completeByOrder(orderId: string, response: StoredResponse): Promise<void> {
    await this.db.query(
      `UPDATE idempotency_keys SET status = 'completed', response_code = $2, response_body = $3
       WHERE order_id = $1 AND status = 'in_progress'`,
      [orderId, response.statusCode, JSON.stringify(response.body)],
    );
  }

  /** The response for an order that is no longer pending, or null while it still is. */
  private async settledResponse(orderId: string): Promise<StoredResponse | null> {
    const { rows } = await this.db.query<{
      status: string;
      subtotal_cents: number;
      fees_cents: number;
      total_cents: number;
      payment_ref: string | null;
      failure_reason: string | null;
      seat_ids: string[];
    }>(
      `SELECT o.status, o.subtotal_cents, o.fees_cents, o.total_cents, COALESCE(p.provider_ref, o.payment_ref) AS payment_ref,
              o.failure_reason,
              COALESCE(array_agg(os.seat_id::text) FILTER (WHERE os.seat_id IS NOT NULL), '{}') AS seat_ids
         FROM orders o LEFT JOIN order_seats os ON os.order_id = o.id LEFT JOIN payments p ON p.order_id = o.id
        WHERE o.id = $1
        GROUP BY o.id, p.provider_ref`,
      [orderId],
    );
    const o = rows[0];
    if (!o || o.status === 'pending') return null;
    if (o.status === 'paid') {
      return {
        statusCode: 201,
        body: {
          orderId,
          status: 'paid',
          seatIds: o.seat_ids,
          subtotalCents: o.subtotal_cents,
          feesCents: o.fees_cents,
          totalCents: o.total_cents,
          paymentReference: o.payment_ref,
        },
      };
    }
    return {
      statusCode: 402,
      body: { error: { code: 'payment_declined', message: o.failure_reason ?? 'Payment failed' }, orderId, status: 'failed' },
    };
  }

  async purgeOlderThan(hours: number): Promise<number> {
    const res = await this.db.query(`DELETE FROM idempotency_keys WHERE created_at < now() - make_interval(hours => $1)`, [
      hours,
    ]);
    return res.rowCount ?? 0;
  }
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}
