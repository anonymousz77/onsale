import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { decodeState } from '../../lib/seats';
import { matchSeats } from '../../world/match';
import type { SeatState } from '../../world/seats';

/**
 * The house as it is now, with my seats marked: everyone else's seats from availability, mine as held for me
 * (a yellow seat with a flag up). `mine` are arena indexes, front to back, left to right.
 * `broken` means the seats could not be placed, so the page falls back to the plain order pose.
 */
export function useHouse(eventId: string, seatIds: string[]) {
  const catalog = useQuery({ queryKey: ['catalog', eventId], queryFn: () => api.catalog(eventId), staleTime: Infinity });
  const avail = useQuery({ queryKey: ['availability', eventId], queryFn: () => api.availability(eventId) });
  const key = seatIds.join(',');
  const house = useMemo(() => {
    if (!catalog.data) return null;
    try {
      return matchSeats(catalog.data.seats.map((s) => ({ id: s.id, section: s.section, row: s.row, seat: s.number })));
    } catch {
      return null;
    }
  }, [catalog.data]);
  const mine = useMemo(
    () => (house ? key.split(',').map((id) => house.at.get(id)).filter((i): i is number => i !== undefined).sort((a, b) => a - b) : []),
    [house, key],
  );
  const states = useMemo<SeatState[] | null>(() => {
    if (!house || !catalog.data || !avail.data) return null;
    const code = new Map(catalog.data.seats.map((s, k) => [s.id, avail.data.states[k]]));
    const own = new Set(key.split(','));
    return house.ids.map((id): SeatState => {
      if (own.has(id)) return 'held';
      const st = decodeState(code.get(id));
      return st === 'held' ? 'theirs' : st;
    });
  }, [house, catalog.data, avail.data, key]);
  const broken = catalog.isError || avail.isError || (!!catalog.data && !house) || (!!house && seatIds.length > 0 && mine.length === 0);
  /** One row under the light, or seats in more than one. */
  const oneRow = !!house && mine.length > 0 && new Set(mine.map((i) => `${house.seats[i]!.section}|${house.seats[i]!.row}`)).size === 1;
  return { states, mine, broken, oneRow };
}
