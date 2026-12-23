import { memo, useState, type ReactNode } from 'react';
import type { CatalogSeat } from '../../lib/api';
import type { SeatState } from '../../world/seats';
import { seatName, usdShort } from './model';

export type ListSection = { id: string; name: string; rows: { row: string; seats: CatalogSeat[] }[] };

const SAY: Record<SeatState, string> = { available: 'open', selected: 'picked by you', held: 'held for you', theirs: 'held by someone else', sold: 'sold' };

/**
 * The same seats as full-size buttons: one fold per section, one row of buttons per row.
 * It needs nothing but the catalog, so it carries the whole choice when the arena can't be drawn.
 */
export const SeatList = memo(function SeatList({ sections, stateOf, onToggle, onlyOpen }: { sections: ListSection[]; stateOf: (id: string) => SeatState; onToggle: (id: string) => void; onlyOpen: boolean }) {
  return (
    <div className="sx-list solid">
      {sections.map((sec) => {
        const open = sec.rows.reduce((n, r) => n + r.seats.filter((s) => stateOf(s.id) === 'available').length, 0);
        const price = sec.rows[0]?.seats[0]?.priceCents ?? 0;
        return (
          <Fold key={sec.id}>
            <summary>
              <span className="sx-sec-name">{sec.name}</span>
              <span className="sx-sec-meta tnum">
                {usdShort(price)} · {open ? `${open} open` : 'sold out'}
              </span>
            </summary>
            {(shown: boolean) => shown && sec.rows.map((r) => (
              <div key={r.row} className="sx-row" role="group" aria-label={`${sec.name}, Row ${r.row}`}>
                <span className="sx-row-name" aria-hidden>
                  Row {r.row}
                </span>
                <div className="sx-row-seats">
                  {r.seats.map((s) => {
                    const st = stateOf(s.id), taken = st === 'sold' || st === 'theirs';
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="sx-seat"
                        data-st={st}
                        data-off={(onlyOpen && taken) || undefined}
                        aria-pressed={st === 'selected' || st === 'held'}
                        aria-disabled={taken || undefined}
                        aria-label={`${seatName(sec.name, s)}, ${usdShort(s.priceCents)}, ${SAY[st]}`}
                        onClick={() => {
                          if (!taken) onToggle(s.id);
                        }}
                      >
                        {s.number}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </Fold>
        );
      })}
    </div>
  );
});

/** A section's fold. Its seat buttons are only built while it is open, so 696 buttons don't re-render on every refresh. */
function Fold({ children }: { children: [ReactNode, (shown: boolean) => ReactNode] }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="sx-sec" onToggle={(e) => setOpen(e.currentTarget.open)}>
      {children[0]}
      {children[1](open)}
    </details>
  );
}
