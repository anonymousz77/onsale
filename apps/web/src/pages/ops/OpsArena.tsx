import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../lib/api';
import { useCue, useWorld } from '../../world/WorldStage';
import { matchSeats } from '../../world/match';
import { buildSeats } from '../../world/layout';
import type { SeatState } from '../../world/seats';

const WIDE = '(min-width: 900px)';
function useWide() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  useEffect(() => {
    const m = matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

const code = (c: string | undefined): SeatState => (c === 's' ? 'sold' : c === 'h' ? 'theirs' : 'available');

/** The plan's fallback (section 6) if the seats can't be read: seat the first N places of a fixed shuffled order, N being the real number sold. */
function shuffled(n: number): number[] {
  const order = Array.from({ length: n }, (_, i) => i);
  let s = 696;
  for (let i = n - 1; i > 0; i--) {
    s = (s * 16807) % 2147483647;
    const j = s % (i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return order;
}

/**
 * `/ops`: the live sale in the arena. Seats from the availability endpoint (no shopping pass needed), the line from the stats.
 * `at` is when the numbers arrived and `poll` how often they do, in seconds, so the line walks at the rate people are really let in.
 */
export function OpsArena({ eventId, waiting, letIn, sold, poll, at }: { eventId: string | undefined; waiting: number; letIn: number; sold: number | null; poll: number; at: number }) {
  const w = useWorld();
  const wide = useWide();
  // Only fetched while the arena runs: without 3D nothing would draw them.
  const catalog = useQuery({ queryKey: ['catalog', eventId], queryFn: () => api.catalog(eventId!), enabled: !!w && !!eventId, staleTime: Infinity });
  const house = useMemo(() => {
    if (!catalog.data) return null;
    try {
      const list = catalog.data.seats;
      const m = matchSeats(list.map((s) => ({ id: s.id, section: s.section, row: s.row, seat: s.number })));
      const index = new Map(list.map((s, i) => [s.id, i]));
      return m.ids.map((id) => index.get(id)!);
    } catch {
      return null;
    }
  }, [catalog.data]);
  const seats = useQuery({
    queryKey: ['availability', eventId],
    queryFn: () => api.availability(eventId!),
    enabled: !!w && !!house,
    refetchInterval: poll * 1000,
  });
  const failed = catalog.isError || (catalog.isSuccess && !house) || (seats.isError && !seats.data);
  const states = useMemo<SeatState[] | null>(() => {
    if (house && seats.data) return house.map((k) => code(seats.data.states[k]));
    if (!failed || sold === null) return null;
    const total = buildSeats().length;
    const out = Array<SeatState>(total).fill('available');
    for (const i of shuffled(total).slice(0, Math.min(sold, total))) out[i] = 'sold';
    return out;
  }, [house, seats.data, failed, sold]);

  useCue(
    (k) => {
      k.reset();
      k.setFlag('A');
      k.setRoom(wide ? { right: 468, bottom: 190 } : { bottom: innerHeight * 0.54 });
      void k.cue('ops');
    },
    [wide],
  );
  useCue((k) => states && k.setSeats(states), [states]);
  useCue((k) => at > 0 && k.setLine(waiting, -1, Math.round(letIn * poll), poll), [at]);
  return null;
}
