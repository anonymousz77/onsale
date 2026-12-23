import { useEffect, useRef } from 'react';
import { useWorld } from '../world/WorldStage';
import type { Seat } from '../world/layout';

/** section, row and seat it hangs on, metres above that seat */
const SPOTS: [string, number, number, number][] = [['Floor A', 1, 6, 3], ['Floor B', 1, 7, 3], ['101', 7, 5, 2.6], ['102', 1, 7, 1.7], ['103', 1, 8, 1.7], ['104', 7, 6, 2.6], ['201', 6, 9, -2.2], ['202', 6, 10, -2.2]];
/** Name and price of every section, pinned to the arena. They are buttons: pressing one flies the camera there. They step aside once you are close. */
export function SectionLabels({ seats, price, open, onPick }: { seats: Seat[]; price: (s: Seat) => number; open: (section: string) => number; onPick: (section: string) => void }) {
  const box = useRef<HTMLDivElement>(null), world = useWorld();
  useEffect(() => {
    if (!world || !box.current) return;
    const off = [...box.current.children].map((el, i) => { const [sec, row, seat, lift] = SPOTS[i]!; return world.pin(el as HTMLElement, seats.findIndex((s) => s.section === sec && s.row === row && s.seat === seat), { lift, near: 36, stay: true }); });
    return () => off.forEach((f) => f());
  }, [world, seats]);
  if (!world) return null;
  return (
    <div ref={box}>{SPOTS.map(([sec]) => { const n = open(sec); return (
      <button key={sec} type="button" className="pin sl" onClick={() => onPick(sec)} aria-label={`${/^\d/.test(sec) ? `Section ${sec}` : sec}, $${price(seats.find((s) => s.section === sec)!)}, ${n ? `${n} open` : 'sold out'}`} data-out={n ? undefined : ''}>
        {sec} <small>{n ? `$${price(seats.find((s) => s.section === sec)!)}` : 'Sold out'}</small></button>); })}</div>
  );
}
