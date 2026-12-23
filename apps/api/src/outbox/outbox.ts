import { randomUUID } from 'node:crypto';
import type { Db } from '../db/pool.js';
import type { Background } from '../lib/background.js';
import type { TicketCodes } from '../tickets/codes.js';

/** After this many failed attempts a row is parked: kept with its error, never retried automatically. */
export const MAX_ATTEMPTS = 10;
/** How long a claimed row is hidden from other workers; a worker that dies loses it after this. */
const LEASE_SEC = 60;
const MAX_BACKOFF_SEC = 600;

interface Row {
  id: string;
  topic: string;
  aggregate_id: string;
  attempts: number;
}

export interface DrainResult {
  processed: number;
  failed: number;
  parked: number;
}

/**
 * The outbox worker (docs/design/payments.md, section 6). Rows are claimed with a lease
 * rather than a long transaction, so it works behind a transaction pooler and inside
 * short serverless invocations. Handlers are idempotent, so a row run twice is harmless.
 */
export class Outbox {
  constructor(
    private readonly deps: {
      db: Db;
      tickets: TicketCodes;
      background: Background;
      onParked?: () => void;
      log?: { error: (o: object, m: string) => void };
    },
  ) {}

  /** Drain soon, without waiting (waitUntil on Vercel). Called by whoever wins a status change. */
  kick(orderId: string): void {
    this.deps.background(this.drain({ aggregateId: orderId }));
  }

  async drain({ limit = 20, aggregateId }: { limit?: number; aggregateId?: string } = {}): Promise<DrainResult> {
    const result: DrainResult = { processed: 0, failed: 0, parked: 0 };
    // A worker that died during a row's last allowed attempt never reached the catch below.
    // Once its lease runs out, park the row here, so it is reported rather than lost.
    const { rows: abandoned } = await this.deps.db.query<{ id: string; topic: string }>(
      `UPDATE outbox SET available_at = 'infinity', last_error = COALESCE(last_error, 'worker stopped during the last attempt')
        WHERE processed_at IS NULL AND attempts >= $1 AND available_at <= now()
          AND ($2::uuid IS NULL OR aggregate_id = $2)
        RETURNING id, topic`,
      [MAX_ATTEMPTS, aggregateId ?? null],
    );
    for (const row of abandoned) this.parked(result, row, new Error('worker stopped during the last attempt'));

    const { rows } = await this.deps.db.query<Row>(
      `UPDATE outbox SET available_at = now() + make_interval(secs => $1), attempts = attempts + 1
        WHERE id IN (SELECT id FROM outbox
                      WHERE processed_at IS NULL AND attempts < $2 AND available_at <= now()
                        AND ($3::uuid IS NULL OR aggregate_id = $3)
                      ORDER BY id
                      FOR UPDATE SKIP LOCKED
                      LIMIT $4)
        RETURNING id, topic, aggregate_id, attempts`,
      [LEASE_SEC, MAX_ATTEMPTS, aggregateId ?? null, limit],
    );
    for (const row of rows) {
      try {
        await this.handle(row);
        await this.deps.db.query('UPDATE outbox SET processed_at = now(), last_error = NULL WHERE id = $1', [row.id]);
        result.processed++;
      } catch (err) {
        const message = (err as Error).message;
        const park = row.attempts >= MAX_ATTEMPTS;
        // A parked row's available_at is 'infinity': never claimed again, and easy to tell apart.
        await this.deps.db.query(
          `UPDATE outbox SET last_error = $2,
                  available_at = CASE WHEN $4 THEN 'infinity'::timestamptz ELSE now() + make_interval(secs => $3) END
            WHERE id = $1`,
          [row.id, message, Math.min(2 ** row.attempts, MAX_BACKOFF_SEC), park],
        );
        result.failed++;
        if (park) this.parked(result, row, err);
      }
    }
    return result;
  }

  private parked(result: DrainResult, row: { id: string; topic: string }, err: unknown): void {
    result.parked++;
    this.deps.onParked?.();
    this.deps.log?.error({ outboxId: row.id, topic: row.topic, err }, 'outbox row parked after too many failures');
  }

  private async handle(row: Row): Promise<void> {
    if (row.topic === 'order.paid') return this.issueTickets(row.aggregate_id);
    if (row.topic === 'order.failed') return; // recorded for the audit trail and a future email
    throw new Error(`no handler for outbox topic ${row.topic}`);
  }

  /** One ticket per seat. ON CONFLICT makes a second run issue nothing new. */
  private async issueTickets(orderId: string): Promise<void> {
    const { rows } = await this.deps.db.query<{ seat_id: string; event_id: string }>(
      `SELECT os.seat_id, o.event_id FROM orders o JOIN order_seats os ON os.order_id = o.id
        WHERE o.id = $1 AND o.status = 'paid'`,
      [orderId],
    );
    if (rows.length === 0) return; // the order is gone (a demo reset): nothing to issue
    const ids = rows.map(() => randomUUID());
    const codes = rows.map((r, i) => this.deps.tickets.sign({ t: ids[i]!, o: orderId, s: r.seat_id, e: r.event_id }));
    await this.deps.db.query(
      `INSERT INTO tickets (id, order_id, seat_id, code)
       SELECT unnest($1::uuid[]), $2, unnest($3::uuid[]), unnest($4::text[])
       ON CONFLICT (seat_id) DO NOTHING`,
      [ids, orderId, rows.map((r) => r.seat_id), codes],
    );
  }
}
