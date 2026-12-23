import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import QRCode from 'qrcode';
import { api, ApiError, money, type OrderView } from '../lib/api';
import { formatDate, useEvent } from '../lib/hooks';
import { loadOrderToken } from '../lib/orderTokens';
import { useAuth, withUser } from '../lib/auth';

/**
 * An order and its tickets, loaded from the API with the order token this browser saved at
 * checkout. It survives a refresh, a new tab or coming back later.
 */
export function OrderPage() {
  const { orderId = '' } = useParams();
  const token = loadOrderToken(orderId);
  const auth = useAuth();
  const { data: event } = useEvent();
  const { data: order, error } = useQuery({
    // The order token saved at checkout first; otherwise the signed-in owner may open it.
    queryKey: ['order', orderId, token ? 'order-token' : auth?.user.id],
    queryFn: () => (token ? api.order(orderId, token) : withUser((userToken) => api.order(orderId, userToken))),
    enabled: !!token || !!auth,
    retry: (n, err) => !(err instanceof ApiError && [400, 401, 403, 404].includes(err.status)) && n < 2,
    // Keep checking while the payment is being confirmed or the tickets are being issued.
    refetchInterval: (q) => {
      const o = q.state.data;
      return o && (o.status === 'pending' || o.ticketsPending) ? 2000 : false;
    },
  });

  if (!token && !auth) {
    return (
      <Message title="Order not found here">
        This order isn’t saved in this browser. <Link to="/signin">Sign in</Link>, or open it on the device you bought on.
      </Message>
    );
  }
  if (error) {
    const status = error instanceof ApiError ? error.status : 0;
    if (status === 404) return <Message title="Order not found">{error.message}</Message>;
    if (status === 401 || status === 403) return <Message title="Link not valid">{error.message}</Message>;
    return <Message title="Can’t load your order">{error.message}</Message>;
  }
  if (!order || !event) {
    return (
      <div className="center-msg">
        <p>Loading your order…</p>
      </div>
    );
  }

  if (order.status === 'pending') {
    return (
      <Message title="Confirming your payment">
        This usually takes a few seconds. This page updates by itself, and you won’t be charged twice.
      </Message>
    );
  }
  if (order.status === 'failed') {
    return (
      <Message title="Payment didn’t go through">
        <span>{order.failureReason ?? 'The payment failed.'}</span> You weren’t charged, and the seats went back on sale.
      </Message>
    );
  }

  const sectionName = new Map(event.layout.map((s) => [s.id, s.name]));
  const seatLabel = (s: OrderView['seats'][number]) =>
    `${sectionName.get(s.section) ?? s.section}, row ${s.row}, seat ${s.number}`;
  const seatById = new Map(order.seats.map((s) => [s.id, s]));
  const [act] = event.name.split(' — ');

  return (
    <section className="confirm">
      <article className="ticket stub" aria-labelledby="stub-heading">
        <div className="ticket-top">
          <p className="fineprint">You’re going</p>
          <h1 id="stub-heading">{act}</h1>
          <dl>
            <dt>When</dt>
            <dd>{formatDate(event.startsAt)}</dd>
            <dt>Where</dt>
            <dd>{event.venue}</dd>
            <dt>Seats</dt>
            <dd>
              {order.seats.map((s) => (
                <div key={s.id}>{seatLabel(s)}</div>
              ))}
            </dd>
          </dl>
        </div>
        <div className="ticket-bottom">
          <dl>
            <dt>Tickets</dt>
            <dd>{money(order.subtotalCents)}</dd>
            <dt>Fees</dt>
            <dd>{money(order.feesCents)}</dd>
            <dt>Paid</dt>
            <dd>{money(order.totalCents)}</dd>
            <dt>Order</dt>
            <dd>{order.orderId.slice(0, 8).toUpperCase()}</dd>
          </dl>
        </div>
      </article>

      <h2>Your tickets</h2>
      {order.ticketsPending && (
        <p className="notice info" role="status">
          Your tickets are on their way. This page updates by itself.
        </p>
      )}
      {order.ticketsFailed && (
        <p className="notice" role="alert">
          Your order is paid and your seats are yours, but issuing the tickets failed. We’re on it; check back soon.
        </p>
      )}
      <ul className="ticket-list">
        {order.tickets.map((t) => {
          const seat = seatById.get(t.seatId);
          return (
            <li key={t.seatId} className="ticket">
              <div className="ticket-top">
                <p className="fineprint">Show this at the door</p>
                <p>{seat ? seatLabel(seat) : 'Seat'}</p>
              </div>
              <div className="ticket-bottom">
                <TicketQr code={t.code} label={seat ? seatLabel(seat) : 'your seat'} />
              </div>
            </li>
          );
        })}
      </ul>
      <p>
        <Link to="/ops">See where your order landed in the live onsale</Link>
      </p>
    </section>
  );
}

function TicketQr({ code, label }: { code: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(code, { errorCorrectionLevel: 'M', margin: 1, width: 220 })
      .then((url) => live && setSrc(url))
      .catch(() => live && setSrc(null));
    return () => {
      live = false;
    };
  }, [code]);
  return src ? (
    <img className="ticket-qr" src={src} width={220} height={220} alt={`Ticket QR code for ${label}`} />
  ) : (
    <div className="ticket-qr" aria-hidden="true" />
  );
}

function Message({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="center-msg">
      <div>
        <h1>{title}</h1>
        <p>{children}</p>
        <p style={{ marginTop: 16 }}>
          <Link to="/">Back to the event</Link>
        </p>
      </div>
    </div>
  );
}
