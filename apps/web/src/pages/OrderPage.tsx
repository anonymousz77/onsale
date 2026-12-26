import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { api, ApiError, type EventInfo, type OrderView } from '../lib/api';
import { useAuth, withUser } from '../lib/auth';
import { useEvent } from '../lib/hooks';
import { loadOrderToken, saveOrderToken } from '../lib/orderTokens';
import { useFly } from '../lib/signal';
import { say } from '../lib/say';
import { StatePage } from '../components/StatePage';
import { DemoLine } from '../components/Footer';
import { Icon } from '../components/Icon';
import { FlagButton } from '../ui/FlagButton';
import { Ticket } from '../ui/Ticket';
import { useMood } from '../ui/lights';
import { reduced } from '../ui/motion';
import { useCue, useWorld } from '../world/WorldStage';
import { addToCalendar, copyPrivateLink, tokenFromHash, useJoinLine } from './order/actions';
import { actName, cardWords, dayWords, dollars, orderNumber, plural, sectionNamer, seatWords, ticketSection, timeWords } from './order/words';
import { useHouse } from './order/useHouse';
import { CodeDialog, type Shown } from './order/CodeDialog';
import './order.css';

const NO_RETRY = [400, 401, 403, 404];

/**
 * An order and its tickets, read with the order token this browser saved at checkout (or brought by a private
 * link), or by its signed-in owner. It survives a refresh, a new tab or coming back later.
 */
export function OrderPage() {
  const { orderId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const linkToken = tokenFromHash(location.hash);
  const token = linkToken ?? loadOrderToken(orderId);
  const auth = useAuth();
  const { data: event } = useEvent();

  // A private link: keep its token in this browser, then take it out of the address bar.
  useEffect(() => {
    if (!linkToken) return;
    saveOrderToken(orderId, linkToken);
    navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: location.state });
  }, [linkToken, orderId, navigate, location.pathname, location.search, location.state]);

  const { data: order, error, refetch, isFetching } = useQuery({
    // The order token first; otherwise the signed-in owner may open it.
    queryKey: ['order', orderId, token ? 'order-token' : auth?.user.id],
    queryFn: () => (token ? api.order(orderId, token) : withUser((userToken) => api.order(orderId, userToken))),
    enabled: !!token || !!auth,
    retry: (n, err) => !(err instanceof ApiError && NO_RETRY.includes(err.status)) && n < 2,
    // While the payment is confirmed or the tickets are issued: every second, then every 5 seconds.
    refetchInterval: (q) => {
      const o = q.state.data;
      if (!o || !(o.status === 'pending' || o.ticketsPending)) return false;
      return q.state.dataUpdateCount < 10 ? 1000 : 5000;
    },
  });

  if (!token && !auth) {
    return (
      <StatePage
        flag="O"
        heading="We can’t find that order"
        action={<FlagButton onClick={() => navigate('/signin', { state: { from: location.pathname } })}>Sign in</FlagButton>}
      >
        <p>It isn’t saved in this browser. Open it on the device you bought on, or sign in to the account that bought it.</p>
      </StatePage>
    );
  }
  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    const mine = <FlagButton onClick={() => navigate('/tickets')}>My tickets</FlagButton>;
    if (status === 404)
      return (
        <StatePage flag="O" heading="We can’t find that order" action={mine}>
          <p>This demo resets itself now and then, and old orders go with it.</p>
        </StatePage>
      );
    if (status === 401 || status === 403)
      return (
        <StatePage flag="L" heading="This link doesn’t work any more" action={mine}>
          <p>Private links last 30 days and only open the order they were made for.</p>
        </StatePage>
      );
    return (
      <StatePage
        flag="F"
        heading="We can’t reach your order right now"
        action={<FlagButton progress={isFetching ? { step: 0, of: 1, label: 'Trying again…' } : null} onClick={() => void refetch()}>Try again</FlagButton>}
      >
        <p>Your order is safe on the server. Check your connection, then try again.</p>
      </StatePage>
    );
  }
  if (!order || !event) return <OrderLoading />;
  if (order.status === 'pending') {
    return (
      <StatePage flag="D" heading="Your payment is still being confirmed">
        <p role="status">You don’t need to do anything. This page checks by itself and usually settles within 90 seconds.</p>
        <p className="od-no">
          {seatWords(order.seats, sectionNamer(event))}, {dollars(order.totalCents)}, order {orderNumber(order.orderId)}. You won’t be charged twice.
        </p>
      </StatePage>
    );
  }
  if (order.status === 'failed') return <PaymentFailed reason={order.failureReason} />;
  if (order.ticketsFailed) {
    return (
      <StatePage
        flag="V"
        heading="Your order is safe, but a ticket got stuck"
        action={<FlagButton progress={isFetching ? { step: 0, of: 1, label: 'Checking…' } : null} onClick={() => void refetch()}>Check again</FlagButton>}
      >
        <p>You’ve paid and the seats are yours. We keep trying to print them.</p>
        <p className="od-no">Order {orderNumber(order.orderId)}</p>
      </StatePage>
    );
  }
  return <OrderShow order={order} event={event} />;
}

function PaymentFailed({ reason }: { reason: string | null }) {
  const line = useJoinLine();
  return (
    <StatePage
      flag="N"
      heading="The payment didn’t go through"
      action={
        <>
          <FlagButton progress={line.busy ? { step: 0, of: 1, label: 'Getting you in line…' } : null} onClick={() => void line.join()}>
            Get back in line
          </FlagButton>
          {line.error && <p className="od-err" role="alert">{line.error}</p>}
        </>
      }
    >
      <p>
        {reason ? `${reason.replace(/\.?$/, '.')} ` : ''}Your seats were released.
      </p>
    </StatePage>
  );
}

function OrderLoading() {
  useFly('D', 'Your order');
  return (
    <section className="od" aria-busy="true">
      <p className="sr" role="status">Loading your order…</p>
      <div className="od-say" aria-hidden>
        <div className="sk-bone od-bone-h" />
        <div className="sk-bone od-bone-p" />
      </div>
      <div className="od-side" aria-hidden>
        <div className="sk-bone od-bone-t" />
        <div className="sk-bone od-bone-t" />
      </div>
    </section>
  );
}

const SHOWN = 'onsale.shown';
/** The show plays once, coming from the till: an order paid in the last ten minutes that this browser hasn't shown yet. */
function useFirstShow(orderId: string, createdAt: string) {
  const [show] = useState(() => {
    if (reduced()) return false;
    try {
      const seen = JSON.parse(localStorage.getItem(SHOWN) ?? '[]') as unknown;
      if (Array.isArray(seen) && seen.includes(orderId)) return false;
    } catch {
      /* nothing remembered */
    }
    return Date.now() - Date.parse(createdAt) < 10 * 60_000;
  });
  useEffect(() => {
    try {
      const seen = JSON.parse(localStorage.getItem(SHOWN) ?? '[]') as unknown;
      const list = Array.isArray(seen) ? (seen as string[]).filter((id) => id !== orderId) : [];
      localStorage.setItem(SHOWN, JSON.stringify([...list, orderId].slice(-20)));
    } catch {
      /* private window: it plays again next time */
    }
  }, [orderId]);
  return show;
}

/** Paid: the lights go down, the follow-spot finds my row, one ticket per seat. */
function OrderShow({ order, event }: { order: OrderView; event: EventInfo }) {
  const codes = new Map(order.tickets.map((t) => [t.seatId, t.code]));
  const issuing = order.ticketsPending || order.seats.some((s) => !codes.has(s.id));
  const flag = issuing ? 'D' : 'C';
  useFly(flag, issuing ? 'Tickets on their way' : 'You’re going');
  useMood('down');
  const show = useFirstShow(order.orderId, order.createdAt);
  const w = useWorld();
  const house = useHouse(order.eventId, order.seats.map((s) => s.id));
  const { states, mine, broken } = house;

  useCue(
    (k) => {
      k.reset();
      k.setFlag(flag);
      if (broken) return void k.cue('order');
      if (!states) return; // stay over the seats until the house is known: coming from the till, the camera is already there
      k.setSeats(states);
      const mid = mine[mine.length >> 1];
      if (mid === undefined) return void k.cue('order');
      k.follow(mid, 1.2 + mine.length * 0.4);
      void k.overSeat(mid, 1.8, innerWidth < 900 ? [0, 0.27] : [-0.2, 0.1]);
    },
    [states, mine, broken, flag],
  );

  const was = useRef(issuing);
  useEffect(() => {
    if (was.current && !issuing) say(`Your ${order.seats.length === 1 ? 'ticket is' : 'tickets are'} ready.`);
    was.current = issuing;
  }, [issuing, order.seats.length]);

  const name = sectionNamer(event);
  const act = actName(event);
  const no = orderNumber(order.orderId);
  const count = plural(order.seats.length, 'ticket');
  const light = w && mine.length ? (house.oneRow ? ' That’s your row under the light.' : ' Those are your seats under the light.') : '';
  const [shown, setShown] = useState<Shown | null>(null);
  const [at, setAt] = useState(0);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2500);
    return () => clearTimeout(t);
  }, [copied]);
  const card = cardWords(order.paymentMethod);

  return (
    <section className="od" data-show={show || undefined} aria-labelledby="od-h">
      <div className="od-say">
        <h1 id="od-h" tabIndex={-1}>You’re going</h1>
        {issuing ? (
          <p role="status">
            {count}, paid {dollars(order.totalCents)}. Your tickets are on their way.
          </p>
        ) : (
          <p>
            {count}, paid {dollars(order.totalCents)}.{light && <span className="od-light">{light}</span>}
          </p>
        )}
        <DemoLine className="od-demo" />
      </div>

      <div className="od-side">
        <ol
          className="od-tickets solid"
          aria-label="Your tickets"
          data-many={order.seats.length > 2 || undefined}
          tabIndex={order.seats.length > 1 ? 0 : undefined}
          onScroll={(e) => {
            const el = e.currentTarget, first = el.firstElementChild as HTMLElement | null;
            if (!first || el.scrollWidth <= el.clientWidth) return;
            setAt(Math.min(order.seats.length - 1, Math.round(el.scrollLeft / (first.offsetWidth + 12))));
          }}
        >
          {order.seats.map((s, i) => {
            const section = ticketSection(name(s.section)), code = codes.get(s.id) ?? null;
            const seatName = `${/^\d/.test(section) ? `Section ${section}` : section}, Row ${s.row}, Seat ${s.number}`;
            return (
              <li key={s.id} style={{ '--i': i } as CSSProperties}>
                <Ticket
                  section={section}
                  row={s.row}
                  seat={s.number}
                  event={act}
                  when={dayWords(event.startsAt)}
                  where={event.venue}
                  order={no}
                  code={code}
                  onShow={code ? () => setShown({ code, section, row: s.row, seat: s.number, name: seatName }) : undefined}
                />
              </li>
            );
          })}
        </ol>
        {order.seats.length > 1 && (
          <p className="od-count tnum" aria-hidden>
            {at + 1} of {order.seats.length}
          </p>
        )}

        <div className="od-acts">
          <button type="button" className="od-link" onClick={() => addToCalendar(event, order, name)}>
            Add to calendar
          </button>
          <button type="button" className="od-link" onClick={() => void copyPrivateLink(order.orderId).then(setCopied)}>
            {copied ? 'Link copied' : 'Copy private link'}
          </button>
          <Link className="od-link" to="/door">
            Try them at the door
          </Link>
          <Link className="od-link" to="/ops">
            See it in Live ops
          </Link>
        </div>

        <details className="od-receipt solid">
          <summary>
            Receipt
            <Icon name="chevron" />
          </summary>
          <dl>
            <div className="od-seats">
              <dt>Seats</dt>
              <dd>{seatWords(order.seats, name)}</dd>
            </div>
            <div>
              <dt>{count}</dt>
              <dd className="tnum">{dollars(order.subtotalCents)}</dd>
            </div>
            <div>
              <dt>Fees</dt>
              <dd className="tnum">{dollars(order.feesCents)}</dd>
            </div>
            <div className="od-total">
              <dt>Total</dt>
              <dd className="tnum">{dollars(order.totalCents)}</dd>
            </div>
            {card && (
              <div>
                <dt>Paid with</dt>
                <dd>{card}</dd>
              </div>
            )}
            <div>
              <dt>Time</dt>
              <dd className="tnum">{timeWords(order.createdAt)}</dd>
            </div>
            <div>
              <dt>Order</dt>
              <dd className="od-mono">{no}</dd>
            </div>
          </dl>
        </details>
      </div>
      <CodeDialog shown={shown} onClose={() => setShown(null)} />
    </section>
  );
}
