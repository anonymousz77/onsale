import { useMemo, useState } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { api, type EventInfo, type OrderSummary, type OrderView } from '../lib/api';
import { savedOrders } from '../lib/orderTokens';
import { useAuth, withUser } from '../lib/auth';
import { useEvent } from '../lib/hooks';
import { useFly } from '../lib/signal';
import { Flag } from '../ui/Flag';
import { FlagButton } from '../ui/FlagButton';
import { GlideTabs } from '../ui/GlideTabs';
import { OriginMenu } from '../ui/OriginMenu';
import { SearchBox } from '../ui/SearchBox';
import { useCue } from '../world/WorldStage';
import { Icon } from '../components/Icon';
import { addToCalendar, copyPrivateLink, useJoinLine } from './order/actions';
import { dayWords, dollars, halyards, orderNumber, plural, sectionNamer, seatWords } from './order/words';
import './tickets.css';

type Kind = 'ready' | 'way' | 'problem';
type Filter = 'all' | Kind;

/** Paid with every ticket issued; paid but still issuing, or the payment still confirming; refused. */
function kindOf(o: OrderSummary): Kind {
  if (o.status === 'failed') return 'problem';
  return o.status === 'paid' && o.ticketCount >= o.seats.length ? 'ready' : 'way';
}
/** An order read with its own token, in the shape the account's list uses. */
const summary = (o: OrderView): OrderSummary => ({ orderId: o.orderId, eventId: o.eventId, status: o.status, createdAt: o.createdAt, totalCents: o.totalCents, seats: o.seats, ticketCount: o.tickets.length });

const LOOK: Record<Kind, { flag: 'C' | 'D' | 'N'; label: string; action: string }> = {
  ready: { flag: 'C', label: 'Ready', action: 'Show tickets' },
  way: { flag: 'D', label: 'On the way', action: 'Open order' },
  problem: { flag: 'N', label: 'Payment refused', action: 'See what happened' },
};

/** A plain page on sky, without the arena. A list deserves quiet. */
export function MyTicketsPage() {
  const auth = useAuth();
  const { data: event } = useEvent();
  const { data, error, refetch, isFetching } = useQuery({
    queryKey: ['my-orders', auth?.user.id],
    queryFn: () => withUser((token) => api.myOrders(token)),
    enabled: !!auth,
    // While anything is on its way, look again now and then.
    refetchInterval: (q) => (q.state.data?.orders.some((o) => kindOf(o) === 'way') ? 5000 : false),
  });
  useFly(error ? 'F' : 'C', 'My tickets');
  useCue((w) => w.reset());

  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const name = useMemo(() => sectionNamer(event), [event]);
  // Orders this browser holds a token for but the account doesn't list (bought as an earlier guest, or opened from a
  // private link): read each with its own token, once the account's list is in, so nothing is fetched twice.
  const saved = useMemo(() => savedOrders(), []);
  const listed = !auth || !!data || !!error;
  const known = useMemo(() => new Set(data?.orders.map((o) => o.orderId)), [data]);
  const extra = useQueries({
    queries: (listed ? saved.filter((o) => !known.has(o.orderId)) : []).map((o) => ({
      queryKey: ['door-order', o.orderId],
      queryFn: () => api.order(o.orderId, o.token),
      retry: false,
      staleTime: 60_000,
    })),
  });
  const extraOrders = extra.map((r) => r.data).filter((o): o is OrderView => !!o);
  const extraKey = extraOrders.map((o) => `${o.orderId}:${o.status}:${o.tickets.length}`).join();
  const orders = useMemo(
    () => [...(data?.orders ?? []), ...extraOrders.map(summary)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, extraKey],
  );
  const extraLoading = extra.some((r) => r.isPending);
  const counts = useMemo(() => {
    const c = { all: orders.length, ready: 0, way: 0, problem: 0 };
    for (const o of orders) c[kindOf(o)]++;
    return c;
  }, [orders]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
    return orders.filter((o) => {
      if (filter !== 'all' && kindOf(o) !== filter) return false;
      if (!q) return true;
      const no = orderNumber(o.orderId);
      const hay = `${no} ${no.replace('-', '')} ${seatWords(o.seats, name)} ${o.seats.map((s) => name(s.section)).join(' ')} ${dayWords(o.createdAt)}`.toLowerCase();
      return q.split(' ').every((w) => hay.includes(w));
    });
  }, [orders, filter, query, name]);

  const guest = !auth || auth.user.guest;
  const loading = (!!auth && !data && !error) || extraLoading;
  const empty = !loading && !error && orders.length === 0;

  return (
    <section className="mt solid" aria-labelledby="mt-h">
      <h1 id="mt-h">My tickets</h1>
      {guest ? (
        <p className="mt-who">
          These are saved in this browser only.{' '}
          <Link to="/signup" state={{ from: '/tickets' }}>
            Save my account
          </Link>
        </p>
      ) : (
        <p className="mt-who">
          Signed in as {auth.user.email}.{auth.user.role === 'admin' && ' This account is an admin, so Live ops lets it reset the sale.'}
        </p>
      )}

      {!empty && (
        <div className="mt-bar">
          <div className="mt-tabs">
            <GlideTabs<Filter>
              label="Show"
              value={filter}
              onChange={setFilter}
              items={[
                { value: 'all', label: `All ${counts.all}` },
                { value: 'ready', label: `Ready ${counts.ready}` },
                { value: 'way', label: `On the way ${counts.way}` },
                { value: 'problem', label: `Problems ${counts.problem}` },
              ]}
            />
          </div>
          <SearchBox label="Search your orders" placeholder="Order number, section or date" value={query} onChange={setQuery} />
        </div>
      )}

      {error && (
        <div className="mt-note" role="alert">
          <p>We can’t load your tickets right now. They’re safe on the server. Check your connection, then try again.</p>
          <button type="button" className="btn2" onClick={() => void refetch()} disabled={isFetching}>
            {isFetching ? 'Trying again…' : 'Try again'}
          </button>
        </div>
      )}

      {loading && (
        <ul className="mt-list" aria-busy="true">
          <li className="sr" role="status">
            Loading your tickets…
          </li>
          {[0, 1, 2].map((i) => (
            <li key={i} className="mt-row mt-bones" aria-hidden>
              <span className="mt-strip" />
              <span className="mt-sky" />
              <span className="mt-words">
                <span className="sk-bone mt-bone-h" />
                <span className="sk-bone mt-bone-p" />
              </span>
            </li>
          ))}
        </ul>
      )}

      {empty && !error && <Empty signedOut={!auth} />}

      {!loading && orders.length > 0 && shown.length === 0 && (
        <div className="mt-note">
          <p role="status">Nothing matches that.</p>
          <button
            type="button"
            className="btn2"
            onClick={() => {
              setQuery('');
              setFilter('all');
            }}
          >
            Clear search
          </button>
        </div>
      )}

      {shown.length > 0 && (
        <ul className="mt-list">
          {shown.map((o) => (
            <OrderRow key={o.orderId} order={o} name={name} event={event} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Empty({ signedOut }: { signedOut: boolean }) {
  const line = useJoinLine();
  return (
    <div className="mt-empty">
      <h2>No tickets yet</h2>
      <p>Get in line and they’ll show up here.</p>
      <FlagButton progress={line.busy ? { step: 0, of: 1, label: 'Getting you in line…' } : null} onClick={() => void line.join()}>
        Get in line
      </FlagButton>
      {line.error && (
        <p className="mt-err" role="alert">
          {line.error}
        </p>
      )}
      {signedOut && (
        <p className="mt-fine">
          Bought them with an account? <Link to="/signin" state={{ from: '/tickets' }}>Sign in</Link>
        </p>
      )}
    </div>
  );
}

/** A narrow card may wrap the seats in words, but never between a label and its value ("Row / A") or before the last seat. */
const keepTogether = (words: string) => words.replace(/\b(Floor|Section|Rows?|Seats?|and) /g, '$1\u00a0');

function OrderRow({ order, name, event }: { order: OrderSummary; name: (id: string) => string; event: EventInfo | undefined }) {
  const navigate = useNavigate();
  const kind = kindOf(order), look = LOOK[kind];
  const words = seatWords(order.seats, name);
  const no = orderNumber(order.orderId);
  const items: { label: string; onSelect: () => void }[] = [{ label: 'Copy private link', onSelect: () => void copyPrivateLink(order.orderId) }];
  if (order.status === 'paid') {
    if (event) items.push({ label: 'Add to calendar', onSelect: () => addToCalendar(event, order, name) });
    items.push({ label: 'Try it at the door', onSelect: () => navigate('/door') });
  }
  return (
    <li className="mt-row" data-kind={kind}>
      <span className="mt-strip" aria-hidden>
        <i />
        <i />
      </span>
      <span className="mt-sky" aria-hidden>
        {halyards(order.seats, name).map((v, i) => (
          <span key={i} className="mt-hal">
            {[...v].map((c, k) => (
              <Flag key={k} code={c} />
            ))}
          </span>
        ))}
      </span>
      <div className="mt-words">
        <h2>{keepTogether(words)}</h2>
        <p className="tnum">
          {plural(order.seats.length, 'ticket')}, {dollars(order.totalCents)}, order {no}
        </p>
      </div>
      <p className="mt-status">
        <span className="hoist mt-flag" aria-hidden>
          <Flag code={look.flag} />
        </span>
        {look.label}
      </p>
      <div className="mt-acts">
        <Link className="btn2 mt-go" to={`/orders/${order.orderId}`} aria-label={`${look.action} for ${words}`}>
          {look.action}
        </Link>
        <OriginMenu label={`More for order ${no}`} trigger={<Icon name="more" />} items={items} />
      </div>
    </li>
  );
}
