import { memo, useMemo, useRef, type KeyboardEvent } from 'react';
import { FOCUS, LOWER, SECTIONS, STAGE, UPPER, type Seat } from '../world/layout';
import type { SeatState } from '../world/seats';

const SAY: Record<SeatState, string> = { available: 'open', selected: 'picked by you', held: 'held for you', theirs: 'held by someone else', sold: 'sold' };
const S = 0.29; // half a seat, in metres: the plan uses the same numbers as the 3D arena
export const rowName = (s: Seat) => `${/^\d/.test(s.section) ? `Section ${s.section}` : s.section}, Row ${s.rowLabel ?? s.row}`;
export const seatName = (s: Seat) => `${rowName(s)}, Seat ${s.seatLabel ?? s.seat}`;

const Mark = memo(function Mark({ s, st, on, off, label, tab }: { s: Seat; st: SeatState; on: boolean; off: boolean; label: string; tab: boolean }) {
  return (
    <g role="gridcell" data-i={s.index} data-st={st} data-tier={s.tier} data-on={on || undefined} data-off={off || undefined} tabIndex={tab ? 0 : -1} aria-label={label} aria-selected={st === 'selected' || st === 'held'} aria-disabled={st === 'sold' || st === 'theirs' || undefined}
      transform={`translate(${s.x.toFixed(2)} ${s.z.toFixed(2)}) rotate(${((-s.rot * 180) / Math.PI).toFixed(1)})`}>
      <rect className="sp-hit" x={-0.4} y={-0.5} width={0.8} height={1} />
      {st === 'sold' ? <circle r={0.2} /> : <rect x={-S} y={-S} width={S * 2} height={S * 2} />}
      {st === 'selected' && <path className="sp-tick" d="M-.18 .01-.05 .14 .19-.13" />}
      {st === 'held' && <path className="sp-flag" d="M-.1 .24V-.24L.2-.1-.1 .03" />}
    </g>
  );
});

/**
 * The arena from straight above, and the keyboard for both views. One tab stop; arrows walk seats and rows,
 * Page Up and Page Down jump sections, Enter picks. Render it with `hidden` while the 3D view is showing: it stays
 * focusable for keyboards and screen readers and reports focus through onPoint, which moves the 3D cursor.
 */
export function SeatPlan({ seats, states, price, focus, onPoint, onToggle, hidden, only }: { seats: Seat[]; states: SeatState[]; price: (s: Seat) => number; focus: number; onPoint: (i: number | null) => void; onToggle: (i: number) => void; hidden?: boolean; only?: Set<number> | null }) {
  const svg = useRef<SVGSVGElement>(null);
  const rows = useMemo(() => { const m = new Map<string, Seat[]>(); for (const s of seats) { const k = `${s.section}|${s.row}`; (m.get(k) ?? m.set(k, []).get(k)!).push(s); } return m; }, [seats]);
  const go = (i: number) => { onPoint(i); svg.current?.querySelector<SVGGElement>(`[data-i="${i}"]`)?.focus({ preventScroll: true }); };
  const key = (e: KeyboardEvent) => {
    const s = seats[focus]!, names = SECTIONS.map((x) => x.name), at = (sec: string, row: number, seat: number) => { const r = rows.get(`${sec}|${row}`); return r?.[Math.max(0, Math.min(r.length - 1, seat - 1))]; };
    const row = rows.get(`${s.section}|${s.row}`)!, sec = names.indexOf(s.section); let to: Seat | undefined;
    if (e.key === 'ArrowRight') to = row[s.seat]; else if (e.key === 'ArrowLeft') to = row[s.seat - 2];
    else if (e.key === 'ArrowDown') to = at(s.section, s.row + 1, s.seat); else if (e.key === 'ArrowUp') to = at(s.section, s.row - 1, s.seat);
    else if (e.key === 'Home') to = row[0]; else if (e.key === 'End') to = row[row.length - 1];
    else if (e.key === 'PageDown') to = at(names[(sec + 1) % names.length]!, 1, 1); else if (e.key === 'PageUp') to = at(names[(sec - 1 + names.length) % names.length]!, 1, 1);
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(focus); return; } else return;
    e.preventDefault(); if (to) go(to.index);
  };
  const hit = (t: EventTarget) => { const g = (t as Element).closest('[data-i]'); return g ? Number(g.getAttribute('data-i')) : null; };
  const arc = (R: number, a: number) => `${(FOCUS.x + R * Math.sin(a)).toFixed(2)} ${(FOCUS.z + R * Math.cos(a)).toFixed(2)}`;
  return (
    <svg ref={svg} className={hidden ? 'sp sp-hidden' : 'sp'} viewBox="-24 -18.2 48 42.4" role="grid" aria-label="Seats. Arrow keys move, Enter picks, Page Down goes to the next section." onKeyDown={key}
      onClick={(e) => { const i = hit(e.target); if (i !== null) { onPoint(i); onToggle(i); } }} onPointerOver={(e) => { if (e.pointerType === 'mouse') onPoint(hit(e.target)); }} onFocus={(e) => { const i = hit(e.target); if (i !== null) onPoint(i); }}>
      <g aria-hidden>
        <path className="sp-stage" d={`M${-STAGE.w / 2} ${STAGE.front - STAGE.d}h${STAGE.w}v${STAGE.d}H2.2v2h-4.4v-2H${-STAGE.w / 2}z`} /><text className="sp-word" x="0" y={STAGE.front - 3.9}>Stage</text>
        {SECTIONS.map((x) => { if (x.tier === 'floor') return <path key={x.name} className="sp-zone" d={`M${x.x0! - 0.2} -4.8h${12 * 0.8 + 0.4}v7H${x.x0! - 0.2}z`} />; const t = x.tier === 'lower' ? LOWER : UPPER, a = x.a0! - 0.006, b = x.a0! + x.cols * x.step! + 0.006, r0 = t.r0 - 0.15, r1 = t.r0 + t.rows * t.tread + 0.25; return <path key={x.name} className="sp-zone" d={`M${arc(r0, a)}A${r0} ${r0} 0 0 0 ${arc(r0, b)}L${arc(r1, b)}A${r1} ${r1} 0 0 1 ${arc(r1, a)}z`} />; })}
      </g>
      {[...rows].map(([k, r]) => <g key={k} role="row" aria-label={rowName(r[0]!)}>{r.map((s) => <Mark key={s.index} s={s} st={states[s.index] ?? 'available'} on={focus === s.index} off={!!only && !only.has(s.index)} tab={focus === s.index} label={`${seatName(s)}, $${price(s)}, ${SAY[states[s.index] ?? 'available']}`} />)}</g>)}
    </svg>
  );
}
