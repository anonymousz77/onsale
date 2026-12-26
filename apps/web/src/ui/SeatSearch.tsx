import { useId, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { Seat } from '../world/layout';
import { findSeats, parseSeatQuery, type Match } from './seatQuery';

/** Search expand. The field is always full size and is uncovered with a clip, so nothing around it moves. */
export function SeatSearch({ seats, open, price, onPreview, onPick }: { seats: Seat[]; open: (i: number) => boolean; price: (s: Seat) => number; onPreview: (m: Match | null) => void; onPick: (m: Match) => void }) {
  const [wide, setWide] = useState(false), [text, setText] = useState(''), [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null), id = useId();
  const hits = useMemo(() => (text.trim() ? findSeats(parseSeatQuery(text), seats, open, price) : []), [text, seats, open, price]);
  const close = () => { setWide(false); setText(''); onPreview(null); };
  const move = (n: number) => { if (!hits.length) return; const i = (at + n + hits.length) % hits.length; setAt(i); onPreview(hits[i]!); };
  return (
    <div className="se" data-open={wide || undefined} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) close(); }}>
      <button type="button" className="se-btn" aria-label={wide ? 'Close search' : 'Find a seat'} aria-expanded={wide} onClick={() => { if (wide) close(); else { flushSync(() => setWide(true)); input.current?.focus({ preventScroll: true }); } /* a hidden field cannot take focus, and iOS only opens the keyboard inside the tap */ }}>
        <svg viewBox="0 0 24 24" aria-hidden><circle cx="10.5" cy="10.5" r="6.5" /><path d="M15.5 15.5 21 21" /></svg>
      </button>
      <input ref={input} className="se-in" type="text" role="combobox" aria-expanded={hits.length > 0} aria-controls={id} aria-activedescendant={hits.length ? `${id}-${at}` : undefined} aria-label="Find a seat" autoComplete="off" tabIndex={wide ? 0 : -1}
        placeholder="Try 102, or 3 together under $130" value={text}
        onChange={(e) => { setText(e.target.value); setAt(0); }}
        onKeyDown={(e) => { if (e.key === 'ArrowDown') { e.preventDefault(); move(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); } else if (e.key === 'Enter' && hits[at]) { onPick(hits[at]!); close(); } else if (e.key === 'Escape') { close(); } }} />
      {wide && text.trim() && (
        <ul className="se-list" id={id} role="listbox" aria-label="Seats found">
          {hits.map((m, i) => <li key={m.seats[0]} id={`${id}-${i}`} role="option" aria-selected={i === at} data-on={i === at || undefined} onPointerEnter={() => { setAt(i); onPreview(m); }} onPointerDown={(e) => e.preventDefault()} onClick={() => { onPick(m); close(); }}>
            <strong>{/^\d/.test(m.section) ? `Section ${m.section}` : m.section}</strong> Row {m.row}, {m.from === m.to ? `Seat ${m.from}` : `Seats ${m.from} to ${m.to}`}<b>${m.each}{m.seats.length > 1 ? ' each' : ''}</b></li>)}
          {!hits.length && <li className="se-none">No open seats match that. Try a different section or fewer seats.</li>}
        </ul>
      )}
    </div>
  );
}
