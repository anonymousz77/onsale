import type { ReactNode, RefObject } from 'react';
import type { PaymentMethod } from '../../lib/api';
import { Hoist } from '../../ui/Flag';
import { FlagButton } from '../../ui/FlagButton';
import { HoldButton } from '../../ui/HoldButton';
import { CardPicker } from '../../ui/CardPicker';
import { SquashSwitch } from '../../ui/SquashSwitch';
import { DemoLine } from '../../components/Footer';
import { Countdown, PhoneKey } from './parts';
import { seatsWord, usd } from './model';

export type CartSeat = { id: string; section: string; plate: string; row: string; number: number; priceCents: number };
export type Notice = { text: string; tone: 'error' | 'info' } | null;
export type Progress = { step: number; of: number; label: string } | null;

export const CARDS: { value: PaymentMethod; name: string; note: string }[] = [
  { value: 'pm_card_visa', name: 'Visa', note: 'goes through' },
  { value: 'pm_card_chargeDeclined', name: 'Declined card', note: 'gets refused' },
  { value: 'pm_card_visa_slow', name: 'Slow card', note: 'takes a few seconds' },
];

type Props = {
  phase: 'pick' | 'pay';
  seats: CartSeat[];
  /** Face value and fees, from the layout and the catalog. */
  faceCents: number;
  totalCents: number;
  clock: { endsAt: number | null; totalMs: number; label: string; onEnd?: () => void };
  maxSeats: number;
  notice: Notice;
  noticeRef: RefObject<HTMLParagraphElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The seat data stopped coming: the hold button waits. */
  stale: boolean;
  onFind: (what: 'together' | 'cheapest' | 'floor') => void;
  onRemove: (id: string) => void;
  onView: ((id: string) => void) | null;
  onHold: () => void;
  holding: Progress;
  holdDone: string | null;
  card: PaymentMethod;
  onCard: (c: PaymentMethod) => void;
  onPay: () => void;
  paying: Progress;
  payDone: string | null;
  onGiveBack: () => void;
  onLeave: () => void;
  /** Phones: the sheet, and what only fits in it. */
  sheet: boolean;
  open: boolean;
  onOpen: (open: boolean) => void;
  onlyOpen: boolean;
  onOnlyOpen: (on: boolean) => void;
};

/** The one solid panel: the clock at the top, your seats, the one yellow action at the bottom. A sheet on narrow screens. */
export function Panel(p: Props) {
  const n = p.seats.length;
  // Reading order: section, then row, then seat number, whatever order they were picked in.
  const seats = [...p.seats].sort((a, b) => a.section.localeCompare(b.section, undefined, { numeric: true }) || a.row.localeCompare(b.row, undefined, { numeric: true }) || a.number - b.number);
  const card = CARDS.find((c) => c.value === p.card) ?? CARDS[0]!;
  const pick = p.phase === 'pick';
  const holdLabel = n === 1 ? 'Hold this seat' : `Hold these ${n} seats`;
  const busy = !!p.holding || !!p.holdDone || !!p.paying || !!p.payDone;
  const last = p.seats[p.seats.length - 1];
  const notice = p.notice && (
    <p ref={p.noticeRef} tabIndex={-1} className="sx-notice" data-tone={p.notice.tone} role={p.notice.tone === 'error' ? 'alert' : 'status'}>
      {p.notice.text}
    </p>
  );

  let action: ReactNode = null;
  if (pick && n > 0)
    action = (
      <FlagButton wide onClick={p.onHold} progress={p.holding} done={p.holdDone} disabled={p.stale || undefined}>
        {p.sheet ? `${holdLabel}, ${usd(p.totalCents)}` : holdLabel}
      </FlagButton>
    );
  if (!pick)
    action = (
      <FlagButton wide onClick={p.onPay} progress={p.paying} done={p.payDone}>
        Pay {usd(p.totalCents)}
      </FlagButton>
    );

  return (
    <aside className="sx-panel solid" data-open={p.open || undefined} aria-labelledby="sx-heading">
      {p.sheet && (
        <button type="button" className="sx-grab" aria-expanded={p.open} onClick={() => p.onOpen(!p.open)}>
          <i aria-hidden />
          <span>{p.open ? 'Show less' : !pick ? 'Cards and details' : n > 1 ? `Show ${n} seats` : 'Show everything'}</span>
        </button>
      )}
      <Countdown endsAt={p.clock.endsAt} totalMs={p.clock.totalMs} label={p.clock.label} onEnd={p.clock.onEnd} />

      {/* On a closed sheet: one line of what matters, as in the phone pictures. */}
      {p.sheet && !p.open && (
        <div className="sx-peek">
          {pick && n === 0 && (
            <>
              <h1 className="sx-h" id="sx-heading" ref={p.headingRef} tabIndex={-1}>
                Choose your seats
              </h1>
              <p className="sx-intro">Tap a section to get closer. You can take up to {p.maxSeats} seats.</p>
              <PhoneKey />
            </>
          )}
          {last && (
            <>
              {!pick && (
                <h1 className="sr" id="sx-heading" ref={p.headingRef} tabIndex={-1}>
                  Pay for your seats
                </h1>
              )}
              {pick && (
                <h1 className="sr" id="sx-heading" ref={p.headingRef} tabIndex={-1}>
                  Choose your seats
                </h1>
              )}
              <div className="sx-peek-seat">
                <Hoist text={last.plate} />
                <span>
                  {n > 1 ? `${n} seats` : `Row ${last.row}, Seat ${last.number}`}
                </span>
                <span className="tnum">{usd(n > 1 ? p.totalCents : last.priceCents)}</span>
              </div>
              {!pick && (
                <p className="sx-peek-card">
                  <span>
                    Test card: <strong>{card.name}</strong>, {card.note}
                  </span>
                  <button type="button" className="sx-link" onClick={() => p.onOpen(true)} disabled={busy}>
                    Change
                  </button>
                </p>
              )}
            </>
          )}
        </div>
      )}

      <div className="sx-body" hidden={p.sheet && !p.open}>
        {!(p.sheet && !p.open) && (
          <h1 className="sx-h" id="sx-heading" ref={p.headingRef} tabIndex={-1}>
            {pick ? 'Choose your seats' : 'Pay for your seats'}
          </h1>
        )}
        {pick && n === 0 && (
          <div className="sx-empty">
            <p>Nothing picked yet. Choose a seat in the arena, or let us find some.</p>
            <div className="sx-finds">
              <button type="button" className="btn2" onClick={() => p.onFind('together')}>
                2 together
              </button>
              <button type="button" className="btn2" onClick={() => p.onFind('cheapest')}>
                Cheapest pair
              </button>
              <button type="button" className="btn2" onClick={() => p.onFind('floor')}>
                On the floor
              </button>
            </div>
          </div>
        )}
        {n > 0 && (
          <ul className="sx-seats" aria-label="Your seats">
            {seats.map((s) => (
              <li key={s.id} className="sx-item">
                <Hoist text={s.plate} />
                <div className="sx-item-name">
                  <strong>{s.section}</strong>
                  <small>
                    Row {s.row}, Seat {s.number}
                  </small>
                  {pick && (
                    <span className="sx-item-acts">
                      {p.onView && (
                        <button type="button" className="sx-link" onClick={() => p.onView!(s.id)} aria-label={`View from ${s.section}, Row ${s.row}, Seat ${s.number}`}>
                          View
                        </button>
                      )}
                      <button type="button" className="sx-link" onClick={() => p.onRemove(s.id)} aria-label={`Remove ${s.section}, Row ${s.row}, Seat ${s.number}`} disabled={busy}>
                        Remove
                      </button>
                    </span>
                  )}
                </div>
                {/* While paying, the summary breaks the total into seats and fees: a fees-in price per row would not add up to it. */}
                {pick && <span className="sx-price tnum">{usd(s.priceCents)}</span>}
              </li>
            ))}
          </ul>
        )}
        {!pick && (
          <div className="sx-cards">
            <h2 className="sx-h2">Pick a test card</h2>
            <CardPicker label="Pick a test card" value={p.card} onChange={p.onCard} cards={CARDS} disabled={busy} />
          </div>
        )}
        {p.sheet && pick && (
          <div className="sx-sheet-only">
            <SquashSwitch label="Only open seats" checked={p.onlyOpen} onChange={p.onOnlyOpen} />
          </div>
        )}
      </div>

      <div className="sx-foot">
        {n > 0 && !(p.sheet && !p.open) && (
          <dl className="sx-sum tnum">
            {pick ? (
              <>
                <div>
                  <dt>Seats</dt>
                  <dd>{usd(p.totalCents)}</dd>
                </div>
                <div>
                  <dt>Fees, already in the price</dt>
                  <dd>included</dd>
                </div>
              </>
            ) : (
              <>
                <div>
                  <dt>
                    {n} {seatsWord(n)}
                  </dt>
                  <dd>{usd(p.faceCents)}</dd>
                </div>
                <div>
                  <dt>Fees</dt>
                  <dd>{usd(p.totalCents - p.faceCents)}</dd>
                </div>
              </>
            )}
            <div className="sx-total">
              <dt>Total</dt>
              <dd>{usd(p.totalCents)}</dd>
            </div>
          </dl>
        )}
        {notice}
        {p.stale && pick && n > 0 && <p className="sx-fine">The button waits until we can see the seats again.</p>}
        {action}
        {pick && n > 0 && <p className="sx-fine">Nobody can take {n === 1 ? 'it' : 'them'} while you pay.</p>}
        {!pick && <p className="sx-fine sx-once">Press it twice if you like. You’ll be charged once.</p>}
      </div>

      <div className="sx-more" hidden={p.sheet && !p.open}>
        {!pick && <p className="sx-fine">There’s no card number to type. This is a demo.</p>}
        <DemoLine className="sx-fine" />
        {pick ? (
          <HoldButton onConfirm={p.onLeave} disabled={busy}>
            Hold to leave
          </HoldButton>
        ) : (
          <HoldButton onConfirm={p.onGiveBack} disabled={busy}>
            Hold to give the seats back
          </HoldButton>
        )}
      </div>
    </aside>
  );
}
