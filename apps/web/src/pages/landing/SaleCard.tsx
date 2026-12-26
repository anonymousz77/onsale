import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, money, type Stats } from '../../lib/api';
import { loadSession, saveSession } from '../../lib/session';
import { withUser } from '../../lib/auth';
import { say } from '../../lib/say';
import { FlagButton } from '../../ui/FlagButton';
import { clock, count, useCatalog, useSale } from './sale';

const pickCard = (s: Stats) => ({ sold: s.sales.ticketsSold, capacity: s.sales.capacity, waiting: s.queue.waiting });

type Place = 'none' | 'line' | 'seats';

/** Whether this tab already has a place in line, or seats held with a pass that is still good. */
function usePlace(eventId: string): Place {
  const [session] = useState(() => loadSession(eventId));
  const [pass, setPass] = useState<string | null>(null);
  useEffect(() => {
    if (session?.accessToken && (session.accessExpiresAt ?? 0) > Date.now()) setPass(session.accessToken);
  }, [session]);
  const cart = useQuery({
    queryKey: ['cart', eventId, pass],
    queryFn: () => api.cart(eventId, pass!),
    enabled: !!pass,
    retry: false,
    staleTime: 10_000,
  });
  if (cart.data && cart.data.seatIds.length > 0) return 'seats';
  return session ? 'line' : 'none';
}

/** The on-sale card is the Blue Peter itself: a thick blue border round a white centre, and the sale in the middle. */
export function SaleCard({ eventId }: { eventId: string | undefined }) {
  const navigate = useNavigate();
  const sale = useSale(eventId, pickCard);
  const catalog = useCatalog(eventId);
  const from = catalog.data?.seats.length ? Math.min(...catalog.data.seats.map((s) => s.priceCents)) : null;
  const n = sale.data;
  const soldOut = !!n && n.capacity > 0 && n.sold >= n.capacity;

  // Said once when it happens, not on every refresh.
  const wasSoldOut = useRef<boolean | null>(null);
  useEffect(() => {
    if (!n) return;
    if (wasSoldOut.current === false && soldOut) say(`Sold out. All ${count(n.capacity)} seats have gone.`);
    if (wasSoldOut.current === true && !soldOut) say('Tickets are on sale again.');
    wasSoldOut.current = soldOut;
  }, [n, soldOut]);

  if (!eventId || !n) {
    return (
      <section className="bp solid" aria-labelledby="bp-h">
        <div className="bp-in" aria-busy="true">
          <h2 id="bp-h" className="sr">
            Loading the event…
          </h2>
          <span className="sk-bone bp-bone bp-bone-h" />
          <span className="sk-bone bp-bone bp-bone-row" />
          <span className="sk-bone bp-bone bp-bone-row bp-bone-tight" />
          <span className="sk-bone bp-bone bp-bone-bar" />
          <span className="sk-bone bp-bone bp-bone-row bp-bone-short" />
          <span className="sk-bone bp-bone bp-bone-btn" />
          <span className="sk-bone bp-bone bp-bone-link" />
        </div>
      </section>
    );
  }

  const stale = sale.isError && (
    <p className="bp-stale" role="status">
      Last update {clock(sale.dataUpdatedAt)}. Trying again.
    </p>
  );
  const bar = (
    <div
      className="bp-bar"
      role="progressbar"
      aria-label="Seats sold"
      aria-valuemin={0}
      aria-valuemax={n.capacity}
      aria-valuenow={n.sold}
      aria-valuetext={`${count(n.sold)} of ${count(n.capacity)} sold`}
    >
      <i style={{ width: `${n.capacity ? Math.min(100, (n.sold / n.capacity) * 100) : 0}%` }} data-full={soldOut || undefined} />
    </div>
  );

  if (soldOut) {
    return (
      <section className="bp solid" aria-labelledby="bp-h">
        <div className="bp-in">
          <h2 id="bp-h">Sold out</h2>
          <p className="bp-out">All {count(n.capacity)} seats have gone. The demo puts them back on sale by itself soon.</p>
          {bar}
          {stale}
          <div className="bp-acts">
            <FlagButton onClick={() => navigate('/ops')}>See how it sold</FlagButton>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="bp solid" aria-labelledby="bp-h">
      <div className="bp-in">
        <h2 id="bp-h">Tickets on sale now</h2>
        {/* Separate lines, so a screen reader pauses between them instead of running them into one sentence. */}
        <div className="bp-row">
          <p className="tnum">
            {count(n.sold)} of {count(n.capacity)} sold
          </p>
          {from !== null ? (
            <p className="bp-from tnum">From {money(from)}, fees included</p>
          ) : (
            // The prices come with the seat list, a moment after the numbers: hold the line so the card does not grow.
            catalog.isPending && <p className="bp-from bp-from-wait" aria-hidden="true" />
          )}
          {n.waiting > 0 && <p className="bp-inline tnum">{count(n.waiting)} in line</p>}
        </div>
        {bar}
        <p className="bp-wait tnum" data-nobody={n.waiting === 0 || undefined}>
          {n.waiting === 0
            ? 'Nobody in line. You’d walk straight in.'
            : `${count(n.waiting)} ${n.waiting === 1 ? 'person' : 'people'} waiting in line`}
        </p>
        {stale}
        <JoinActions eventId={eventId} />
      </div>
    </section>
  );
}

function JoinActions({ eventId }: { eventId: string }) {
  const navigate = useNavigate();
  const place = usePlace(eventId);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  // Joining again, from any tab, keeps the same place: the place belongs to the user.
  async function join() {
    setJoining(true);
    setError(null);
    try {
      const res = await withUser((userToken) => api.joinQueue(eventId, userToken));
      saveSession({ eventId, queueToken: res.queueToken });
      navigate('/queue');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'We couldn’t get you in line. Try again.');
      setJoining(false);
    }
  }

  const go = place === 'seats' ? () => navigate('/seats') : place === 'line' ? () => navigate('/queue') : () => void join();
  const label = place === 'seats' ? 'Back to your seats' : place === 'line' ? 'Back to your place' : 'Get in line';
  return (
    <>
      <div className="bp-acts">
        <FlagButton onClick={go} progress={joining ? { step: 0, of: 1, label: 'Getting you in line…' } : null}>
          {label}
        </FlagButton>
        <Link to="/ops" className="bp-watch">
          Watch it sell
        </Link>
      </div>
      {error && (
        <p className="bp-err" role="alert" tabIndex={-1} ref={errorRef}>
          {error}
        </p>
      )}
    </>
  );
}
