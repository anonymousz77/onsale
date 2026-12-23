import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { api, money, type OrderSummary } from '../lib/api';
import { useAuth, withUser } from '../lib/auth';
import { formatDate, useEvent } from '../lib/hooks';

const STATUS: Record<OrderSummary['status'], string> = {
  paid: 'Paid',
  pending: 'Confirming payment',
  failed: 'Payment didn’t go through',
};

/** "Section 101, row A, seats 5, 6", one group per row. */
function seatSummary(seats: OrderSummary['seats'], sectionName: (id: string) => string): string {
  if (seats.length === 0) return 'No seats';
  const rows = new Map<string, number[]>();
  for (const s of seats) {
    const key = `${s.section}|${s.row}`;
    rows.set(key, [...(rows.get(key) ?? []), s.number]);
  }
  return [...rows]
    .map(([key, numbers]) => {
      const [section = '', row = ''] = key.split('|');
      return `${sectionName(section)}, row ${row}, seat${numbers.length > 1 ? 's' : ''} ${numbers.join(', ')}`;
    })
    .join('; ');
}

export function MyTicketsPage() {
  const auth = useAuth();
  const { data: event } = useEvent();
  const { data, error } = useQuery({
    queryKey: ['my-orders', auth?.user.id],
    queryFn: () => withUser((token) => api.myOrders(token)),
    enabled: !!auth,
  });

  if (!auth) {
    return (
      <div className="center-msg">
        <div>
          <h1>My tickets</h1>
          <p>
            <Link to="/signin">Sign in</Link> to see the tickets on your account.
          </p>
        </div>
      </div>
    );
  }

  const names = new Map(event?.layout.map((s) => [s.id, s.name]) ?? []);
  const sectionName = (id: string) => names.get(id) ?? id;

  return (
    <section className="confirm">
      <h1>My tickets</h1>
      {auth.user.guest && (
        <p className="notice info">
          You’re buying as a guest. <Link to="/signup">Create an account</Link> to keep these tickets on any device.
        </p>
      )}
      {error && <p className="notice">{error.message}</p>}
      {!data && !error && <p aria-busy="true">Loading your tickets…</p>}
      {data && data.orders.length === 0 && (
        <p>
          No tickets yet. <Link to="/">Buy tickets</Link>
        </p>
      )}
      {data && data.orders.length > 0 && (
        <ul className="ticket-list">
          {data.orders.map((o) => (
            <li key={o.orderId}>
              <article className="ticket">
                <div className="ticket-top">
                  <p className="fineprint">
                    {formatDate(o.createdAt)} · {STATUS[o.status]}
                  </p>
                  <Link to={`/orders/${o.orderId}`}>{seatSummary(o.seats, sectionName)}</Link>
                </div>
                <div className="ticket-bottom">
                  <p>
                    <b>{money(o.totalCents)}</b> · {o.ticketCount} ticket{o.ticketCount === 1 ? '' : 's'}
                  </p>
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
