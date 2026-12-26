import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadOrderToken, saveOrderToken } from '../lib/orderTokens';
import { OrderPage } from './OrderPage';
import { calendarFile } from './order/actions';
import { orderNumber, seatWords } from './order/words';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const ORDER = 'b3f1c2d4-0000-4000-8000-000000000001';
const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-20T19:00:00.000Z',
  onsaleAt: '2026-12-20T19:00:00.000Z',
  layout: [{ id: '101', name: 'Section 101', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 10, x: 0, y: 0, rotate: 0 }],
  rules: { holdSeconds: 300, passSeconds: 300, maxSeats: 8, admitPerSecond: 25 },
};
const paid = {
  orderId: ORDER,
  eventId: 'e1',
  status: 'paid',
  seats: [
    { id: 's1', section: '101', row: 'A', number: 5 },
    { id: 's2', section: '101', row: 'A', number: 6 },
  ],
  subtotalCents: 25800,
  feesCents: 3596,
  totalCents: 29396,
  failureReason: null,
  createdAt: '2026-12-23T10:00:00.000Z',
  paymentMethod: 'pm_card_visa',
  tickets: [
    { seatId: 's1', code: 'eyJ2IjoxfQ.sig1' },
    { seatId: 's2', code: 'eyJ2IjoxfQ.sig2' },
  ],
  ticketsPending: false,
  ticketsFailed: false,
};

function show(orderBody: unknown, status = 200, path = `/orders/${ORDER}`) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
    String(url).includes('/orders/') ? json(orderBody, status) : json(event),
  );
  vi.stubGlobal('fetch', fetchMock);
  const router = createMemoryRouter(
    [
      { path: '/orders/:orderId', element: <OrderPage /> },
      { path: '/tickets', element: <p>my tickets page</p> },
      { path: '/signin', element: <p>sign in page</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { fetchMock, router };
}
const orderCalls = (f: ReturnType<typeof show>['fetchMock']) => f.mock.calls.filter(([u]) => String(u).includes('/orders/'));

describe('OrderPage', { timeout: 15000 }, () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('loads the order with the token this browser saved and shows one ticket per seat, each with an SVG code, with no router state', async () => {
    saveOrderToken(ORDER, 'order-token-1');
    const { fetchMock } = show(paid);
    const codes = await screen.findAllByRole('button', { name: /^Show the entry code for Section 101, Row A, Seat [56] full screen$/ });
    expect(codes).toHaveLength(2);
    expect(document.querySelectorAll('svg.qr')).toHaveLength(2);
    expect(document.querySelector('img')).toBeNull(); // no data: pictures: the code is SVG
    expect(screen.getByRole('heading', { name: 'You’re going', level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/2 tickets, paid \$293\.96\./)).toBeInTheDocument();
    expect(screen.getByText('$293.96')).toBeInTheDocument();
    expect(screen.getAllByText('Order B3F1-C2D4')).toHaveLength(2);
    const call = orderCalls(fetchMock)[0]!;
    expect((call[1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer order-token-1' });
  });

  it('puts the card that was used on the receipt, in plain words', async () => {
    saveOrderToken(ORDER, 't');
    show(paid);
    expect(await screen.findByText('Visa test card')).toBeInTheDocument();
    expect(screen.getByText('Receipt')).toBeInTheDocument();
    expect(screen.getByText('$258.00')).toBeInTheDocument();
    expect(screen.getByText('$35.96')).toBeInTheDocument();
  });

  it('opens the code full screen for the door', async () => {
    saveOrderToken(ORDER, 't');
    show(paid);
    fireEvent.click(await screen.findByRole('button', { name: /Seat 6 full screen/ }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Turn your brightness up.');
    expect(dialog).toHaveTextContent('Section 101, Row A, Seat 6');
    expect(dialog.querySelector('svg.qr')).not.toBeNull();
  });

  it('says so when this browser has no token for the order, and offers to sign in', async () => {
    const { router } = show(paid);
    expect(await screen.findByText(/isn’t saved in this browser/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/signin'));
    expect(router.state.location.state).toEqual({ from: `/orders/${ORDER}` });
  });

  it('opens a private link: the token in the fragment is used, kept in this browser and taken out of the address bar', async () => {
    const { fetchMock, router } = show(paid, 200, `/orders/${ORDER}#k=link-token`);
    await screen.findAllByRole('button', { name: /full screen/ });
    expect((orderCalls(fetchMock)[0]![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer link-token' });
    expect(loadOrderToken(ORDER)).toBe('link-token');
    await waitFor(() => expect(router.state.location.hash).toBe(''));
  });

  it('shows a failed payment with its reason and a way back into the line', async () => {
    saveOrderToken(ORDER, 't');
    show({ ...paid, status: 'failed', failureReason: 'Your card was declined.', seats: [], tickets: [] });
    expect(await screen.findByRole('heading', { name: 'The payment didn’t go through' })).toBeInTheDocument();
    expect(screen.getByText(/Your card was declined\. Your seats were released\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get back in line' })).toBeInTheDocument();
  });

  it('tells the buyer tickets are on their way while they are being issued, and keeps checking', async () => {
    saveOrderToken(ORDER, 't');
    const { fetchMock } = show({ ...paid, tickets: [], ticketsPending: true });
    expect(await screen.findByText(/Your tickets are on their way/)).toBeInTheDocument();
    expect(screen.getAllByText('On its way')).toHaveLength(2);
    await waitFor(() => expect(orderCalls(fetchMock).length).toBeGreaterThan(1), { timeout: 2500 });
  });

  it('says the payment is still being confirmed while it is pending', async () => {
    saveOrderToken(ORDER, 't');
    show({ ...paid, status: 'pending', tickets: [], paymentMethod: null });
    expect(await screen.findByRole('heading', { name: 'Your payment is still being confirmed' })).toBeInTheDocument();
    // At a money moment the page says what the money is for, and that it is taken once.
    expect(screen.getByText(/Section 101, Row A, Seats 5 and 6, \$293\.96, order [0-9A-F]{4}-[0-9A-F]{4}\. You won’t be charged twice\./)).toBeInTheDocument();
  });

  it('says a ticket got stuck, with the order number, and checks again on request', async () => {
    saveOrderToken(ORDER, 't');
    const { fetchMock } = show({ ...paid, tickets: [], ticketsFailed: true });
    expect(await screen.findByRole('heading', { name: 'Your order is safe, but a ticket got stuck' })).toBeInTheDocument();
    expect(screen.getByText('Order B3F1-C2D4')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(orderCalls(fetchMock)).toHaveLength(2));
  });

  it('cannot find an order the demo has reset away', async () => {
    saveOrderToken(ORDER, 't');
    show({ error: { code: 'order_not_found', message: 'gone' } }, 404);
    expect(await screen.findByRole('heading', { name: 'We can’t find that order' })).toBeInTheDocument();
    expect(screen.getByText(/resets itself now and then/)).toBeInTheDocument();
  });

  it('says a link has run out when the token is refused', async () => {
    saveOrderToken(ORDER, 't');
    show({ error: { code: 'invalid_order_token', message: 'This order link is invalid or has expired.' } }, 401);
    expect(await screen.findByRole('heading', { name: 'This link doesn’t work any more' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'My tickets' })).toBeInTheDocument();
  });
});

describe('order words', () => {
  const name = (id: string) => (id === 'FL-B' ? 'Floor B' : `Section ${id}`);
  it('reads seats the way people say them', () => {
    expect(seatWords([{ id: 'a', section: '103', row: '4', number: 9 }, { id: 'b', section: '103', row: '4', number: 8 }], name)).toBe('Section 103, Row 4, Seats 8 and 9');
    expect(seatWords([{ id: 'a', section: 'FL-B', row: 'B', number: 5 }], name)).toBe('Floor B, Row B, Seat 5');
    expect(orderNumber('8f2ac1d9-7b0e-4c55-a1aa-000000000000')).toBe('8F2A-C1D9');
  });
  it('writes a calendar file with the real start, the venue and the seats, and no invented end', () => {
    const ics = calendarFile(event, paid, name);
    expect(ics).toContain('DTSTART:20270120T190000Z');
    expect(ics).toContain('LOCATION:Harbourfront Arena');
    expect(ics).toContain('DESCRIPTION:Section 101\\, Row A\\, Seats 5 and 6. Order B3F1-C2D4.');
    expect(ics).not.toContain('DTEND');
  });
});
