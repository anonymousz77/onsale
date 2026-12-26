import { useEffect, useMemo, useRef } from 'react';
import { useCue, useWorld } from '../../world/WorldStage';
import { CUES } from '../../world/cues';
import { composeTall } from './compose';
import type { Signal } from '../../ui/signals';
import type { Stats } from '../../lib/api';
import {
  CUE_FOR,
  MODEL_PLACE,
  POLL_MS,
  countedStates,
  houseFor,
  liveStates,
  useAvailability,
  useCatalog,
  useSale,
  withModel,
  type Stop,
} from './sale';

const pickLine = (s: Stats) => ({ waiting: s.queue.waiting, admitted: s.queue.admitted, sold: s.sales.ticketsSold });

/**
 * The arena is the live sale: a figure in a seat is a ticket sold, a tipped-up seat is in someone else's cart,
 * a figure on the quay is a person waiting. Draws nothing it was not told by the API, except the labelled
 * models of the three story stops while one of them is in view.
 */
export function ArenaSync({ eventId, stop, tries, flag }: { eventId: string; stop: Stop; tries: number; flag: Signal }) {
  const w = useWorld();
  const catalog = useCatalog(eventId);
  const availability = useAvailability(eventId);
  const { data: line } = useSale(eventId, pickLine);

  const house = houseFor(catalog.data?.seats);
  const real = useMemo(() => {
    if (house && availability.data) return liveStates(house, availability.data);
    // The seats can't be matched or read: show how many are sold, not which.
    if (catalog.isError || (catalog.data && !house) || availability.isError) return line ? countedStates(line.sold) : null;
    return null; // still loading: an empty arena, no invented people
  }, [house, availability.data, availability.isError, catalog.isError, catalog.data, line]);
  const states = useMemo(() => (real && stop === 'hold' ? withModel(real, tries) : real), [real, stop, tries]);

  useCue((k) => {
    k.reset();
    k.setBunting(true);
  });
  useCue((k) => k.setFlag(flag), [flag]);
  useCue((k) => void k.cue(CUE_FOR[stop]), [stop]);
  // On phones, keep the act's name on the stand skirts whatever the card measures (see composeTall).
  useEffect(() => {
    if (!w || stop !== 'hero') return;
    let last = 1;
    const compose = () => {
      const title = document.querySelector<HTMLElement>('.ln-title');
      if (!title) return;
      const head = document.querySelector<HTMLElement>('.hd')?.offsetHeight ?? 52;
      const pose = composeTall(CUES.landing.tall, innerWidth, innerHeight, head, title.getBoundingClientRect().top + scrollY);
      const k = pose ? Math.tan((CUES.landing.tall.fov * Math.PI) / 360) / Math.tan((pose.fov * Math.PI) / 360) : 1;
      if (Math.abs(k - last) < 0.01) return; // the card settled within a pixel or two: no new flight
      last = k;
      if (pose) void w.fly(pose, 1.2);
      else void w.cue('landing', 1.2);
    };
    compose();
    const hero = document.querySelector('.ln-hero');
    const ro = typeof ResizeObserver === 'undefined' || !hero ? null : new ResizeObserver(compose);
    if (hero) ro?.observe(hero);
    addEventListener('resize', compose);
    return () => {
      ro?.disconnect();
      removeEventListener('resize', compose);
    };
  }, [w, stop]);
  useCue((k) => {
    if (states) k.setSeats(states);
  }, [states]);

  // The line walks at the rate people are really let in: how many went through since the last refresh, over that time.
  const lastAdmitted = useRef<number | null>(null);
  const waiting = line?.waiting, admitted = line?.admitted;
  useEffect(() => {
    if (!w || waiting === undefined || admitted === undefined) return;
    const before = lastAdmitted.current;
    lastAdmitted.current = admitted;
    if (stop === 'line') {
      // The model: you are the yellow figure at place 38, and refreshing never moves you.
      w.setLine(Math.max(waiting, MODEL_PLACE), MODEL_PLACE - 1, 0, 0);
      return;
    }
    const moved = before === null ? 0 : Math.max(0, admitted - before);
    w.setLine(waiting, -1, moved, POLL_MS / 1000);
  }, [w, stop, waiting, admitted]);

  return null;
}
