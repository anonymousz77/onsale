import type { Db } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import type { TicketCodes } from './codes.js';

export interface Admitted {
  valid: true;
  ticketId: string;
  orderId: string;
  seat: { id: string; section: string; row: string; number: number };
  scannedAt: string;
}

/**
 * The door check (docs/design/payments.md, section 8): the signature proves the ticket is
 * ours, the signed event must be tonight's, and Postgres lets each ticket in exactly once.
 */
export async function verifyTicket(deps: { db: Db; tickets: TicketCodes }, code: string, eventId: string): Promise<Admitted> {
  const claims = deps.tickets.verify(code);
  if (!claims) throw new AppError(400, 'invalid_ticket', 'This code is not a genuine ticket.');
  if (claims.e !== eventId) {
    // Name the night the ticket is for, so the door can say so. The event may be gone after a reset.
    const { rows: ev } = await deps.db.query<{ name: string; starts_at: Date }>(
      'SELECT name, starts_at FROM events WHERE id::text = $1',
      [claims.e],
    );
    throw new AppError(
      409,
      'wrong_event',
      'This ticket is for a different event.',
      ev[0] ? { ticketEvent: { name: ev[0].name, startsAt: ev[0].starts_at.toISOString() } } : {},
    );
  }

  // The single-use guard: only the first scan finds scanned_at still empty.
  const { rows } = await deps.db.query<{ id: string; order_id: string; seat_id: string; scanned_at: Date }>(
    `UPDATE tickets SET scanned_at = now() WHERE code = $1 AND scanned_at IS NULL
     RETURNING id, order_id, seat_id, scanned_at`,
    [code],
  );
  if (rows[0]) {
    const { rows: seats } = await deps.db.query<Admitted['seat']>(
      'SELECT id, section, row_label AS row, seat_number AS number FROM seats WHERE id = $1',
      [rows[0].seat_id],
    );
    return {
      valid: true,
      ticketId: rows[0].id,
      orderId: rows[0].order_id,
      seat: seats[0]!,
      scannedAt: rows[0].scanned_at.toISOString(),
    };
  }

  const { rows: used } = await deps.db.query<{ scanned_at: Date }>('SELECT scanned_at FROM tickets WHERE code = $1', [code]);
  if (used[0]) {
    throw new AppError(409, 'already_used', 'This ticket has already been scanned.', {
      firstScannedAt: used[0].scanned_at.toISOString(),
    });
  }
  // A genuine signature for a ticket that is gone: its order was removed by a demo reset.
  throw new AppError(404, 'ticket_not_found', 'This ticket no longer exists. The demo may have been reset.');
}
