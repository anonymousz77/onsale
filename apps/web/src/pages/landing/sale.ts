import { useQuery } from '@tanstack/react-query';
import { api, type Availability, type CatalogSeat, type Stats } from '../../lib/api';
import { buildSeats, type Seat } from '../../world/layout';
import { matchSeats } from '../../world/match';
import type { SeatState } from '../../world/seats';

/** The landing page refreshes every 5 seconds: new buyers sit down and the line moves at that pace. */
export const POLL_MS = 5000;

/**
 * The live numbers, shared by every part of the page through one query. Each part selects only what it
 * shows, so a refresh re-renders that part and nothing around it.
 */
export function useSale<T>(eventId: string | undefined, select: (s: Stats) => T) {
  return useQuery({
    queryKey: ['stats', eventId],
    queryFn: () => api.stats(eventId!),
    enabled: !!eventId,
    refetchInterval: POLL_MS,
    select,
  });
}

export const isSoldOut = (s: Stats) => s.sales.capacity > 0 && s.sales.ticketsSold >= s.sales.capacity;

/** The seat catalog never changes during a sale. */
export function useCatalog(eventId: string | undefined) {
  return useQuery({
    queryKey: ['catalog', eventId],
    queryFn: () => api.catalog(eventId!),
    enabled: !!eventId,
    staleTime: Infinity,
    retry: 3,
  });
}

/** Seat states for everyone, readable without a shopping pass. */
export function useAvailability(eventId: string | undefined) {
  return useQuery({
    queryKey: ['availability', eventId],
    queryFn: () => api.availability(eventId!),
    enabled: !!eventId,
    refetchInterval: POLL_MS,
  });
}

export type House = { seats: Seat[]; ids: string[]; at: Map<string, number>; byId: Map<string, CatalogSeat & { k: number }> };

/** The catalog matched to the arena once per catalog. null when it doesn't fit: the page then only shows how many are sold. */
const houses = new WeakMap<CatalogSeat[], House | null>();
export function houseFor(catalog: CatalogSeat[] | undefined): House | null {
  if (!catalog) return null;
  if (houses.has(catalog)) return houses.get(catalog)!;
  let house: House | null;
  try {
    const m = matchSeats(catalog.map((s) => ({ id: s.id, section: s.section, row: s.row, seat: s.number })));
    house = { ...m, byId: new Map(catalog.map((s, k) => [s.id, { ...s, k }])) };
  } catch {
    house = null;
  }
  houses.set(catalog, house);
  return house;
}

const code = (c: string | undefined): SeatState => (c === 's' ? 'sold' : c === 'h' ? 'theirs' : 'available');

/** Every arena seat as the API says it is right now. */
export function liveStates(house: House, availability: Availability): SeatState[] {
  return house.ids.map((id) => code(availability.states[house.byId.get(id)?.k ?? -1]));
}

/**
 * When the catalog can't be matched to the arena: seat the first N places of a fixed shuffled order, where N is
 * the real number sold. The page then shows how many are sold, not which (plan, section 6).
 */
const ARENA = buildSeats();
const SHUFFLED = (() => {
  const order = ARENA.map((s) => s.index);
  let x = 696;
  for (let i = order.length - 1; i > 0; i--) {
    x = (x * 1103515245 + 12345) % 2147483648;
    const j = x % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
})();
export function countedStates(sold: number): SeatState[] {
  const out: SeatState[] = ARENA.map(() => 'available');
  for (const i of SHUFFLED.slice(0, Math.max(0, Math.min(sold, SHUFFLED.length)))) out[i] = 'sold';
  return out;
}

// ---- the three story stops: small models running in the browser -------------------------------------------

export type Stop = 'hero' | 'line' | 'hold' | 'till' | 'end';

/** Where the camera stands for each part of the page. */
export const CUE_FOR = { hero: 'landing', line: 'line', hold: 'hold', till: 'till', end: 'landing' } as const;

/** Your place in the model line. */
export const MODEL_PLACE = 38;

/** The four seats the hold camera looks at: Section 103, row 1, seats 7 to 10 in arena order. */
export const MODEL_SEATS = [318, 319, 320, 321] as const;

/** The seats other people sit in when they try your four, nearest first so the camera sees them. */
const AT = { x: 4.6, y: 1.8, z: 5.4 };
const NEAREST = ARENA.filter((s) => !(MODEL_SEATS as readonly number[]).includes(s.index))
  .map((s) => ({ i: s.index, d: Math.hypot(s.x - AT.x, s.y - AT.y, s.z - AT.z) }))
  .sort((a, b) => a.d - b.d)
  .map((s) => s.i);

/** The real states with the model on top: your four seats held, and one more person sitting down for every try. */
export function withModel(states: SeatState[], tries: number): SeatState[] {
  const out = states.slice();
  for (const i of MODEL_SEATS) out[i] = 'held';
  let left = tries;
  for (const i of NEAREST) {
    if (left <= 0) break;
    if (out[i] === 'available') {
      out[i] = 'sold';
      left--;
    }
  }
  return out;
}

/** "5 minutes", "90 seconds": the real hold time, said the way a person would. */
export function spokenTime(seconds: number): string {
  if (seconds >= 60 && seconds % 60 === 0) {
    const m = seconds / 60;
    return `${m} minute${m === 1 ? '' : 's'}`;
  }
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

/** "Midnight Signal — Live in Concert" prints as "Midnight Signal". */
export const actOf = (name: string) => name.split(' — ')[0]!;

export const count = (n: number) => n.toLocaleString('en-US');

/** "14:02" */
export const clock = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
