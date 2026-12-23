import { useCallback, useEffect, useRef, useState, type FocusEvent } from 'react';
import { useLocation, useNavigate } from 'react-router';
import './landing.css';
import { formatDate, useEvent } from '../lib/hooks';
import { useFly } from '../lib/signal';
import type { EventInfo } from '../lib/api';
import type { Signal } from '../ui/signals';
import { StatePage } from '../components/StatePage';
import { REPO_URL } from '../components/Header';
import { ArenaSync } from './landing/ArenaSync';
import { SaleCard } from './landing/SaleCard';
import { HoldStop, LineStop, PayStop } from './landing/Stops';
import { actOf, isSoldOut, useSale, type Stop } from './landing/sale';

/** `/`  The real sale is happening in front of you. When someone buys, a person sits down. */
export function LandingPage() {
  const { data: event, error, refetch } = useEvent();

  // The event can still fail after the box office woke: say so the way the gate does, and keep trying until it answers.
  // A retry with no data flips the query back to pending, so the waking state stays up until the event arrives.
  const [asleep, setAsleep] = useState(false);
  useEffect(() => {
    if (event) setAsleep(false);
    else if (error) setAsleep(true);
  }, [error, event]);
  useEffect(() => {
    if (!asleep) return;
    const t = setInterval(() => void refetch({ cancelRefetch: false }), 5000);
    return () => clearInterval(t);
  }, [asleep, refetch]);

  if (asleep && !event) {
    return (
      <StatePage flag="Z" heading="The box office is waking up">
        <p>It dozes off when nobody’s around. This usually takes a few seconds, and it opens by itself.</p>
      </StatePage>
    );
  }
  return <Landing event={event} />;
}

const flagFor = (stop: Stop, soldOut: boolean): Signal => (stop === 'hold' ? 'X' : stop === 'till' ? 'C' : soldOut ? 'N' : 'P');

function Landing({ event }: { event: EventInfo | undefined }) {
  const soldOut = useSale(event?.id, isSoldOut).data ?? false;
  const [stop, setStop] = useState<Stop>('hero');
  const [tries, setTries] = useState(0);
  // Back from the line after "Hold to leave": flag O says so for four seconds. A reload doesn't say it again.
  const location = useLocation();
  const navigate = useNavigate();
  const [left, setLeft] = useState(() => (location.state as { left?: boolean } | null)?.left === true);
  useEffect(() => {
    if (!left) return;
    void navigate('.', { replace: true, state: null });
    const t = setTimeout(() => setLeft(false), 4000);
    return () => clearTimeout(t);
  }, [left, navigate]);
  const flag = left ? 'O' : flagFor(stop, soldOut);
  useFly(flag, event ? `${actOf(event.name)} at ${event.venue}` : 'Tickets');

  // When a stop crosses the middle of the window the camera flies there. Scrolling stays normal.
  const root = useRef<HTMLDivElement>(null);
  const ready = !!event;
  useEffect(() => {
    const el = root.current;
    if (!el || !ready || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) if (e.isIntersecting) setStop((e.target as HTMLElement).dataset.stop as Stop);
      },
      { rootMargin: '-50% 0px -50% 0px' },
    );
    el.querySelectorAll('[data-stop]').forEach((s) => io.observe(s));
    return () => io.disconnect();
  }, [ready]);
  // Keyboard: moving focus into a stop takes the camera there too, whatever the window's height.
  const onFocus = useCallback((e: FocusEvent<HTMLDivElement>) => {
    const s = (e.target as HTMLElement).closest<HTMLElement>('[data-stop]');
    if (s?.dataset.stop) setStop(s.dataset.stop as Stop);
  }, []);

  // While the page is idle, fetch the next two pages so getting in line is instant.
  useEffect(() => {
    // Only in a build: the dev server compiles each module when it is asked for, so there is nothing to win there.
    if (!import.meta.env.PROD) return;
    const go = () => {
      // A failed prefetch costs nothing: the route loads its chunk again when it is opened.
      import('./QueuePage').catch(() => undefined);
      import('./SeatsPage').catch(() => undefined);
    };
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(go, { timeout: 6000 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(go, 3000);
    return () => clearTimeout(id);
  }, []);

  return (
    <div className="ln" ref={root} onFocus={onFocus}>
      {event && <ArenaSync eventId={event.id} stop={stop} tries={tries} flag={flag} />}
      <section className="ln-hero" data-stop="hero" aria-label="Tickets">
        <div className="ln-title">
          {event ? (
            <>
              <h1>{actOf(event.name)}</h1>
              <p className="ln-when">
                Live<span className="ln-desk"> in concert</span> at {event.venue}
                <span className="ln-desk">, </span>
                <br className="ln-phone" />
                {formatDate(event.startsAt)}
              </p>
            </>
          ) : (
            <div aria-hidden className="ln-title-bones">
              <span className="sk-bone ln-bone-title" />
              <span className="sk-bone ln-bone-when" />
            </div>
          )}
        </div>
        {left && (
          <p className="ln-gone solid" role="status">
            You left the line.
          </p>
        )}
        <SaleCard eventId={event?.id} />
      </section>
      {event && (
        <>
          <LineStop />
          <HoldStop holdSeconds={event.rules.holdSeconds} tries={tries} onTry={() => setTries((n) => n + 1)} />
          <PayStop eventId={event.id} />
          <Built />
        </>
      )}
    </div>
  );
}

/** The end of the page: how it's built, and the load test's own numbers. */
function Built() {
  return (
    <section className="ln-built solid" data-stop="end" aria-labelledby="ln-built-h">
      <div className="ln-built-say">
        <h2 id="ln-built-h">See how it’s built</h2>
        <p>2,000 buyers and 2,000 visitors arrived at once. 0 seats were sold twice.</p>
      </div>
      <ul className="ln-links">
        <li>
          <a href={REPO_URL}>Source code</a>
          <p>The API, the web app, the 3D arena and every test, open under the MIT licence.</p>
        </li>
        <li>
          <a href={`${REPO_URL}/blob/main/docs/ARCHITECTURE.md`}>Architecture notes</a>
          <p>How the line, the holds and the till keep every seat sold once and every buyer charged once.</p>
        </li>
        <li>
          <a href={`${REPO_URL}/blob/main/load/README.md`}>Load-test results</a>
          <p>4,000 people on one small machine, then every sale audited in Postgres.</p>
        </li>
      </ul>
    </section>
  );
}
