import type { Db } from '../db/pool.js';
import { AppError } from '../lib/errors.js';

/** Seats one account may buy for one event. Equal to the purchase_limit CHECK in migration 003. */
export const MAX_SEATS_PER_PERSON = 8;

/** How many more seats this user may buy for this event (paid and pending orders count). */
export async function remainingSeats(db: Pick<Db, 'query'>, eventId: string, userId: string): Promise<number> {
  const { rows } = await db.query<{ seats: number }>(
    'SELECT seats FROM event_purchase_totals WHERE event_id = $1 AND user_id = $2',
    [eventId, userId],
  );
  return Math.max(0, MAX_SEATS_PER_PERSON - (rows[0]?.seats ?? 0));
}

export const limitReached = (remaining: number) =>
  new AppError(
    409,
    'limit_reached',
    `You can buy at most ${MAX_SEATS_PER_PERSON} seats for this event; ${remaining} left.`,
    { remaining },
  );
