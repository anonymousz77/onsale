import { ApiError, type CatalogSeat, type SectionLayout } from '../../lib/api';
import { decodeState } from '../../lib/seats';
import { matchSeats } from '../../world/match';
import type { Seat } from '../../world/layout';
import type { SeatState } from '../../world/seats';
import type { Signal } from '../../ui/signals';

/** The arena's seats paired with the catalog. null when the catalog doesn't fit the arena: the page then works from Plan-less List alone. */
export type House = { seats: Seat[]; ids: string[]; at: Map<string, number> };
export function buildHouse(catalog: CatalogSeat[]): House | null {
  try {
    return matchSeats(catalog.map((s) => ({ id: s.id, section: s.section, row: s.row, seat: s.number })));
  } catch {
    return null;
  }
}

/** Always two decimals: the panel adds these up, so $258 and $258.00 must never sit side by side. */
export const usd = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(cents / 100);
/** Whole dollars when the price is whole, as on the section labels: $129, or $146.98. */
export const usdShort = (cents: number) => (cents % 100 === 0 ? `$${cents / 100}` : usd(cents));

/** 04:32, never a negative time. */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** What a seat is right now, from this buyer's point of view. */
export function seatState(code: string | undefined, picked: boolean, mine: boolean): SeatState {
  const s = decodeState(code);
  if (mine && s !== 'sold') return 'held';
  if (picked && s === 'available') return 'selected';
  return s === 'held' ? 'theirs' : s;
}

export const sectionTitle = (layout: SectionLayout | undefined, id: string) => layout?.name ?? (/^\d/.test(id) ? `Section ${id}` : id);
export const seatName = (sectionName: string, s: Pick<CatalogSeat, 'row' | 'number'>) => `${sectionName}, Row ${s.row}, Seat ${s.number}`;

export const seatsWord = (n: number) => (n === 1 ? 'seat' : 'seats');

/** The words for the seat allowance (4.7: up to 8 seats per person, fewer once some are bought). */
export function limitText(allowance: number, max: number): string {
  if (allowance <= 0) return `You’ve already bought ${max} seats for this event. That’s the most one person can take.`;
  if (allowance < max) return `You can take ${allowance} more ${seatsWord(allowance)}. ${max} seats is the most one person can take.`;
  return `${max} seats is the most one person can take.`;
}

export type PayOutcome = {
  text: string;
  /** The flag the page flies with this notice, if it changes. */
  flag?: Signal;
  /** Keep the idempotency key: the next press is the same attempt, so it can never charge twice. */
  keepKey: boolean;
  /** The hold is gone: back to choosing. */
  lost?: boolean;
  /** The shopping pass ended. */
  expired?: boolean;
};

export const SEATS_LOST = 'Your hold ran out and those seats went back on sale. The map is up to date, so pick again.';

/** What a failed Pay press means, and what the visitor does next (plan 9.5). */
export function payOutcome(err: unknown): PayOutcome {
  if (!(err instanceof ApiError)) return { text: 'Something went wrong on our side. Press Pay again: you won’t be charged twice.', keepKey: true };
  if (err.code === 'network_error') return { text: 'We lost the connection. Press Pay again: you won’t be charged twice.', keepKey: true };
  if (err.status === 401) return { text: '', keepKey: false, expired: true };
  if (err.status === 402) return { text: 'Your card was declined. Your seats are still held. Choose another card.', flag: 'N', keepKey: false };
  if (err.code === 'request_in_progress')
    return { text: 'Your payment is still being processed. Hold on a moment, then press Pay again.', flag: 'D', keepKey: true };
  if (err.code === 'hold_expired' || err.code === 'seats_unavailable') return { text: SEATS_LOST, keepKey: false, lost: true };
  if (err.code === 'limit_reached') return { text: err.message, keepKey: false };
  return { text: 'Something went wrong on our side. Press Pay again: you won’t be charged twice.', keepKey: err.status >= 500 || err.status === 0 };
}
