import { useEffect, useRef, useState, type ReactNode } from 'react';
import { money } from '../../lib/api';
import { say } from '../../lib/say';
import { FlagButton } from '../../ui/FlagButton';
import { useWorldFailed } from '../../world/WorldStage';
import { useLights } from '../../ui/lights';
import { MODEL_PLACE, MODEL_SEATS, count, houseFor, spokenTime, useCatalog, type Stop } from './sale';

const MODEL_NOTE = 'A small model running in your browser. The real one works the same way, on the server.';

/** One window high, one white card: left, right, left. The camera flies here when the stop crosses the middle of the window. */
function StopCard({ id, side, children, still }: { id: Exclude<Stop, 'hero' | 'end'>; side: 'left' | 'right'; children: ReactNode; still?: ReactNode }) {
  return (
    <section className={`ln-stop ln-${side}`} data-stop={id} aria-labelledby={`ln-${id}-h`}>
      {still}
      <div className="ln-card solid">
        {children}
        <p className="ln-note">{MODEL_NOTE}</p>
      </div>
    </section>
  );
}

function Tally({ items, busy }: { items: [number, string][]; busy?: boolean }) {
  return (
    <div className="sk ln-tally" aria-busy={busy || undefined}>
      <dl className="sk-real ln-nums">
        {items.map(([n, label]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className="num">{count(n)}</dd>
          </div>
        ))}
      </dl>
      <div className="sk-bones ln-nums" aria-hidden>
        {items.map(([, label]) => (
          <span key={label} className="sk-bone ln-bone-num" />
        ))}
      </div>
    </div>
  );
}

/** Without 3D, the line stop shows the still of the line instead. */
function LineStill() {
  const failed = useWorldFailed();
  const lights = useLights();
  // Only when 3D can't run, and only once the stop is near: the first page shows one still at most (section 14).
  const [near, setNear] = useState(typeof IntersectionObserver === 'undefined');
  const spot = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = spot.current;
    if (!failed || near || !el) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '100px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [failed, near]);
  if (!failed) return null;
  if (!near) return <span ref={spot} className="ln-still" aria-hidden />;
  return (
    <picture className="ln-still" aria-hidden>
      <source media="(max-aspect-ratio: 9/10)" srcSet={`/stills/line-tall-${lights}.webp`} />
      <img src={`/stills/line-wide-${lights}.webp`} alt="" loading="lazy" decoding="async" />
    </picture>
  );
}

/** 1. Refreshing the page never moves you. */
export function LineStop() {
  const [refreshes, setRefreshes] = useState(0);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const refresh = () => {
    const n = refreshes + 1;
    setRefreshes(n);
    setBusy(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setBusy(false), 420);
    say(`Refreshed ${count(n)} ${n === 1 ? 'time' : 'times'}. Still number ${MODEL_PLACE} in line.`, { atMostEveryMs: 800 });
  };
  return (
    <StopCard id="line" side="left" still={<LineStill />}>
      <div className="sk" aria-busy={busy || undefined}>
        <div className="sk-real">
          <h2 id="ln-line-h">You wait in a fair line</h2>
          <p className="ln-say">
            Thousands of people can arrive in the same second. Everyone gets a place in the order they came, and refreshing the page doesn’t move
            you.
          </p>
        </div>
        <div className="sk-bones ln-bones-text" aria-hidden>
          <span className="sk-bone ln-bone-h" />
          <span className="sk-bone ln-bone-h ln-bone-short" />
          <span className="sk-bone ln-bone-p" />
          <span className="sk-bone ln-bone-p" />
          <span className="sk-bone ln-bone-p ln-bone-short" />
        </div>
      </div>
      <div className="ln-toy">
        <button type="button" className="btn2 ln-btn" onClick={refresh}>
          Refresh the page
        </button>
        <Tally
          busy={busy}
          items={[
            [refreshes, refreshes === 1 ? 'refresh' : 'refreshes'],
            [MODEL_PLACE, 'still your place'],
          ]}
        />
      </div>
    </StopCard>
  );
}

/** 2. Four seats or none, held for the real hold time. */
export function HoldStop({ holdSeconds, tries, onTry }: { holdSeconds: number; tries: number; onTry: () => void }) {
  const n = MODEL_SEATS.length;
  return (
    <StopCard id="hold" side="right">
      <h2 id="ln-hold-h">Your seats are held for you</h2>
      <p className="ln-say">
        Pick {n === 4 ? 'four' : n} seats and you get all {n === 4 ? 'four' : n} or none. They’re yours for {spokenTime(holdSeconds)}. If you walk
        away they go back on sale by themselves.
      </p>
      <div className="ln-toy">
        <button
          type="button"
          className="btn2 ln-btn"
          onClick={() => {
            onTry();
            say(`${count(tries + 1)} ${tries + 1 === 1 ? 'person' : 'people'} tried. Nobody got your seats.`, { atMostEveryMs: 800 });
          }}
        >
          Let someone else try them
        </button>
        <Tally
          items={[
            [tries, tries === 1 ? 'person tried' : 'people tried'],
            [0, 'got your seats'],
          ]}
        />
      </div>
    </StopCard>
  );
}

/** 3. The till remembers the first press. The price is the real price of the four seats in the last stop. */
export function PayStop({ eventId }: { eventId: string }) {
  const [presses, setPresses] = useState(0);
  const house = houseFor(useCatalog(eventId).data?.seats);
  const prices = house ? MODEL_SEATS.map((i) => house.byId.get(house.ids[i]!)?.priceCents) : [];
  const total = prices.length && prices.every((p) => p !== undefined) ? prices.reduce<number>((a, p) => a + p!, 0) : null;
  const charges = presses > 0 ? 1 : 0;
  return (
    <StopCard id="till" side="left">
      <h2 id="ln-till-h">You pay exactly once</h2>
      <p className="ln-say">Double-click, lose your signal, press it again. The till remembers your first try and answers with the same receipt.</p>
      <div className="ln-toy">
        <FlagButton
          className="ln-pay tnum"
          onClick={() => {
            const n = presses + 1;
            setPresses(n);
            say(`${count(n)} ${n === 1 ? 'press' : 'presses'}, 1 charge.`, { atMostEveryMs: 800 });
          }}
        >
          {total === null ? 'Pay' : `Pay ${money(total)}`}
        </FlagButton>
        <Tally
          items={[
            [presses, presses === 1 ? 'press' : 'presses'],
            [charges, charges === 1 ? 'charge' : 'charges'],
          ]}
        />
      </div>
    </StopCard>
  );
}
