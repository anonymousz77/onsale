import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { saveOrderToken } from '../lib/orderTokens';
import { OrderPage } from './OrderPage';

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
  tickets: [
    { seatId: 's1', code: 'eyJ2IjoxfQ.sig1' },
    { seatId: 's2', code: 'eyJ2IjoxfQ.sig2' },
  ],
  ticketsPending: false,
  ticketsFailed: false,
};

function show(orderBody: unknown, status = 200) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
    String(url).includes('/orders/') ? json(orderBody, status) : json(event),
  );
  vi.stubGlobal('fetch', fetchMock);
  const router = createMemoryRouter([{ path: '/orders/:orderId', element: <OrderPage /> }], {
    initialEntries: [`/orders/${ORDER}`],
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return fetchMock;
}

describe('OrderPage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it('loads the order with the token this browser saved and shows one QR ticket per seat, with no router state', async () => {
    saveOrderToken(ORDER, 'order-token-1');
    const fetchMock = show(paid);
    const qrs = await screen.findAllByRole('img', { name: /Ticket QR code for Section 101, row A, seat/ });
    expect(qrs).toHaveLength(2);
    expect(qrs[0]!.getAttribute('src')).toMatch(/^data:image\/png;base64,/);
    expect(screen.getByText('$293.96')).toBeInTheDocument();
    const orderCall = fetchMock.mock.calls.find(([url]) => String(url).includes(`/orders/${ORDER}`));
    expect((orderCall![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer order-token-1' });
  });

  it('says so when this browser has no token for the order', async () => {
    show(paid);
    expect(await screen.findByText(/isn’t saved in this browser/)).toBeInTheDocument();
  });

  it('shows a failed payment with its reason', async () => {
    saveOrderToken(ORDER, 't');
    show({ ...paid, status: 'failed', failureReason: 'Your card was declined.', seats: [], tickets: [] });
    expect(await screen.findByText('Your card was declined.')).toBeInTheDocument();
  });

  it('tells the buyer tickets are on their way while they are being issued', async () => {
    saveOrderToken(ORDER, 't');
    show({ ...paid, tickets: [], ticketsPending: true });
    expect(await screen.findByText(/Your tickets are on their way/)).toBeInTheDocument();
  });
});
