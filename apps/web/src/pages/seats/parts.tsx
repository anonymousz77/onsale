import { memo, useEffect, useRef, useState, type ReactElement } from 'react';
import type { SeatState } from '../../world/seats';
import { say } from '../../lib/say';
import { clock } from './model';

/** The five states, each with its own shape, so colour is never alone. */
const MARKS: Record<SeatState, ReactElement> = {
  available: <path d="M3 3h16v9H3zM3 14h16v5H3z" className="k-open" />,
  selected: (
    <>
      <path d="M3 3h16v9H3zM3 14h16v5H3z" className="k-you" />
      <path d="M6 8l3 3 6-6" className="k-tick" />
    </>
  ),
  held: (
    <>
      <path d="M5 21V2" className="k-pole" />
      <path d="M6 3h13l-3 4 3 4H6z" className="k-you" />
    </>
  ),
  theirs: <path d="M3 3h16v9H3z" className="k-theirs" />,
  sold: (
    <>
      <circle cx="11" cy="7" r="4.6" className="k-sold" />
      <path d="M3.5 20c0-5 3-7.4 7.5-7.4s7.5 2.4 7.5 7.4z" className="k-sold" />
    </>
  ),
};
export const Mark = ({ st }: { st: SeatState }) => (
  <svg viewBox="0 0 22 22" className="k-mark" aria-hidden>
    {MARKS[st]}
  </svg>
);

const KEY: [SeatState, string][] = [
  ['available', 'Open'],
  ['selected', 'Picked by you'],
  ['held', 'Held for you'],
  ['theirs', 'Held by someone else'],
  ['sold', 'Sold'],
];
export function Key() {
  return (
    <ul className="sx-key solid" aria-label="What the seats mean">
      {KEY.map(([st, label]) => (
        <li key={st}>
          <Mark st={st} />
          {label}
        </li>
      ))}
    </ul>
  );
}

/** The short key on a phone's sheet: the same marks as the desktop key, for the four states you can meet while choosing. */
const PHONE_KEY: [SeatState, string][] = [
  ['available', 'Open'],
  ['selected', 'Yours'],
  ['theirs', 'Held by others'],
  ['sold', 'Sold'],
];
export function PhoneKey() {
  return (
    <ul className="sx-pkey" aria-label="What the seats mean">
      {PHONE_KEY.map(([st, label]) => (
        <li key={st}>
          <Mark st={st} />
          {label}
        </li>
      ))}
    </ul>
  );
}

/**
 * The clock at the top of the panel. It keeps its own second, so the page around it doesn't re-render.
 * Screen readers hear it at 60, 30 and 10 seconds only.
 */
export const Countdown = memo(function Countdown({ endsAt, totalMs, label, onEnd }: { endsAt: number | null; totalMs: number; label: string; onEnd?: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  const said = useRef<Set<number>>(new Set());
  const end = useRef(onEnd);
  useEffect(() => {
    end.current = onEnd;
  });
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(t);
  }, []);
  const left = endsAt === null ? 0 : Math.max(0, endsAt - now);
  const secs = Math.ceil(left / 1000);
  useEffect(() => {
    if (endsAt === null) return;
    for (const mark of [60, 30, 10])
      if (secs === mark && !said.current.has(mark)) {
        said.current.add(mark);
        say(mark === 60 ? 'One minute left.' : `${mark} seconds left.`);
      }
    if (secs === 0) end.current?.();
  }, [secs, endsAt]);
  const urgent = endsAt !== null && left < 60_000;
  return (
    <div className="sx-clock" data-urgent={urgent || undefined}>
      <p className="sx-time">
        <span className="num">{clock(left)}</span>
        <span className="sx-left">{urgent ? 'less than a minute left' : label}</span>
      </p>
      <div className="sx-drain" aria-hidden>
        <b style={{ transform: `scaleX(${totalMs > 0 ? Math.min(1, left / totalMs) : 0})` }} />
      </div>
    </div>
  );
});
