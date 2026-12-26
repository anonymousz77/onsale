import { useEffect, useRef, useState } from 'react';
import { useCue, useWorld } from '../../world/WorldStage';
import type { Seat } from '../../world/layout';
import type { SeatState } from '../../world/seats';
import { SectionLabels } from '../../ui/SectionLabels';
import { SeatPlan } from '../../ui/SeatPlan';

export type Room = { top?: number; right?: number; bottom?: number; left?: number };

type Props = {
  seats: Seat[];
  states: SeatState[];
  /** Dollars, fees included, for the kit's labels. */
  price: (s: Seat) => number;
  /** The words under a seat's name on the hover label. */
  priceText: (i: number) => string;
  name: (i: number) => string;
  /** 'pick' frees the camera over the bowl, 'pay' stands behind your seats, 'view' sits you in one. */
  mode: 'pick' | 'pay' | 'view';
  /** The seat to stand behind while paying, or to sit in for the view. */
  focusSeat: number | null;
  room: Room;
  /** Which tab shows: the plan is visible on 'plan', and stays on the page hidden on 'arena' as the keyboard for the 3D seats. */
  tab: 'arena' | 'plan' | 'list';
  only: Set<number> | null;
  /** Section first, then seat (phones). */
  phone: boolean;
  onToggle: (i: number) => void;
  /** Phones: the seat nearest a second tap, for the View and Add strip. */
  onNear: (i: number | null) => void;
  onEscape?: () => void;
};

/** The arena on /seats: seat states, the camera, section labels, the hover label and the plan that doubles as its keyboard. */
export function Arena({ seats, states, price, priceText, name, mode, focusSeat, room, tab, only, phone, onToggle, onNear, onEscape }: Props) {
  const w = useWorld();
  const [focus, setFocus] = useState(() => Math.max(0, states.indexOf('available')));
  const [hot, setHot] = useState<number | null>(null);
  const [zoomed, setZoomed] = useState<string | null>(null);
  const tip = useRef<HTMLDivElement>(null);
  const live = useRef({ onToggle, onNear, phone, zoomed, mode, onEscape });
  useEffect(() => {
    live.current = { onToggle, onNear, phone, zoomed, mode, onEscape };
  });

  useCue((k) => {
    k.reset();
    // Beside the panel the camera's frame starts under the header, where the bunting only shows as a cut edge (07 has none);
    // above the phone's sheet it hangs whole across the top (m3).
    if (innerWidth > 900) k.setBunting(false);
  });
  useCue((k) => k.setSeats(states), [states]);
  useCue((k) => k.only(only), [only]);
  useCue((k) => k.setRoom(room), [room.top, room.right, room.bottom, room.left]);
  useCue(
    (k) => {
      if (mode === 'view' && focusSeat !== null) void k.sit(focusSeat);
      else if (mode === 'pay' && focusSeat !== null) void k.overSeat(focusSeat);
      else {
        setZoomed(null);
        void k.cue('bowl').then(() => k.free(true));
      }
    },
    [mode, focusSeat, room.right, room.bottom],
  );

  // Taps and hover only while choosing.
  useEffect(() => {
    if (!w || mode !== 'pick') return;
    const offTap = w.onTap((i) => {
      if (i === null) return;
      const l = live.current;
      if (!l.phone) return l.onToggle(i);
      const sec = seats[i]!.section;
      if (l.zoomed !== sec) {
        setZoomed(sec);
        l.onNear(null);
        void w.toSection(sec).then(() => w.free(true));
      } else {
        l.onNear(i);
        w.point(i);
      }
    });
    const offHover = w.onHover(setHot);
    return () => {
      offTap();
      offHover();
      w.free(false);
      setHot(null);
    };
  }, [w, mode, seats]);

  useEffect(() => {
    if (!w || mode !== 'pick') return;
    w.point(hot);
    if (hot !== null && tip.current) return w.pin(tip.current, hot, { lift: 1.5, stay: true });
  }, [w, hot, mode]);

  // Escape goes back to the whole bowl; arrow keys turn your head while sitting.
  useEffect(() => {
    if (!w) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [role="radiogroup"], [role="tablist"]')) return;
      if (e.key === 'Escape') {
        if (live.current.mode === 'view') live.current.onEscape?.();
        else if (live.current.mode === 'pick') {
          setZoomed(null);
          live.current.onNear(null);
          void w.cue('bowl').then(() => w.free(true));
        }
        return;
      }
      if (live.current.mode !== 'view') return;
      const turn: Record<string, [number, number]> = { ArrowLeft: [-0.09, 0], ArrowRight: [0.09, 0], ArrowUp: [0, 0.07], ArrowDown: [0, -0.07] };
      const d = turn[e.key];
      if (d) {
        e.preventDefault();
        w.look(d[0], d[1]);
      }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [w]);

  const pickSection = (sec: string) => {
    setZoomed(sec);
    onNear(null);
    void w?.toSection(sec).then(() => w.free(true));
  };
  const open = (sec: string) => seats.reduce((n, s) => n + (s.section === sec && states[s.index] === 'available' ? 1 : 0), 0);

  return (
    <>
      {mode === 'pick' && tab === 'arena' && <SectionLabels seats={seats} price={price} open={open} onPick={pickSection} />}
      {mode === 'pick' && (
        <div ref={tip} className="tip pin" hidden={hot === null || tab !== 'arena'}>
          {hot !== null && (
            <>
              {name(hot)}
              <small>{priceText(hot)}, fees included</small>
            </>
          )}
        </div>
      )}
      {mode === 'pick' && (tab === 'arena' || tab === 'plan') && (
        <div className={tab === 'plan' ? 'sx-plan solid' : undefined}>
          <SeatPlan
            seats={seats}
            states={states}
            price={price}
            focus={focus}
            only={only}
            hidden={tab !== 'plan'}
            onPoint={(i) => {
              if (i !== null) setFocus(i);
              setHot(i);
            }}
            onToggle={onToggle}
          />
        </div>
      )}
    </>
  );
}
