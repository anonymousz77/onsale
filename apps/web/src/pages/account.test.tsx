import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, type InitialEntry } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAuth } from '../lib/auth';
import { MyTicketsPage } from './MyTicketsPage';
import { OrderPage } from './OrderPage';
import { SignInPage, SignUpPage } from './AuthPages';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const USER = '6f0d1f6e-0000-4000-8000-000000000001';
const ORDER = 'b3f1c2d4-0000-4000-8000-000000000001';
const FAILED = 'c7a055f1-0000-4000-8000-000000000002';
const session = (guest: boolean, n = 1, role = 'user') => ({
  user: { id: USER, email: guest ? null : 'sam@example.com', guest, role },
  userAccessToken: `access-${n}`,
  accessExpiresAt: Date.now() + 15 * 60_000,
  refreshToken: `refresh-${n}`,
});
const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-20T19:00:00.000Z',
  onsaleAt: '2026-12-20T19:00:00.000Z',
  layout: [
    { id: '101', name: 'Section 101', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 10, x: 0, y: 0, rotate: 0 },
    { id: '201', name: 'Section 201', tier: 'upper', priceCents: 6900, rows: 6, seatsPerRow: 18, x: 0, y: 0, rotate: 0 },
  ],
  rules: { holdSeconds: 300, passSeconds: 300, maxSeats: 8, admitPerSecond: 25 },
};
const seats = [
  { id: 's1', section: '101', row: 'A', number: 5 },
  { id: 's2', section: '101', row: 'A', number: 6 },
];
const readyOrder = { orderId: ORDER, eventId: 'e1', status: 'paid', createdAt: '2026-12-23T10:00:00.000Z', totalCents: 29396, seats, ticketCount: 2 };
const failedOrder = {
  orderId: FAILED,
  eventId: 'e1',
  status: 'failed',
  createdAt: '2026-12-22T10:00:00.000Z',
  totalCents: 15956,
  seats: [{ id: 's9', section: '201', row: 'F', number: 1 }],
  ticketCount: 0,
};

type Route = (url: string, init?: RequestInit) => Response | undefined;
function serve(route: Route) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async (url, init) => route(String(url), init) ?? json(event),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function renderAt(entry: InitialEntry, routes: { path: string; element: React.ReactNode }[]) {
  const router = createMemoryRouter(
    [
      ...routes,
      { path: '/tickets', element: <p>my tickets page</p> },
      { path: '/', element: <p>home page</p> },
      { path: '/queue', element: <p>queue page</p> },
    ],
    { initialEntries: [entry] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const bodyOf = (init?: RequestInit) => JSON.parse(String(init?.body ?? '{}'));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('My tickets', { timeout: 15000 }, () => {
  it('lists the user’s orders, each with one button to its tickets', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    const fetchMock = serve((url) => (url.endsWith('/me/orders') ? json({ orders: [readyOrder] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    const link = await screen.findByRole('link', { name: 'Show tickets for Section 101, Row A, Seats 5 and 6' });
    expect(link).toHaveAttribute('href', `/orders/${ORDER}`);
    // Read aloud as plain spaces; the no-break spaces only steer where a narrow card wraps.
    const title = screen.getByRole('heading', { name: (n) => n.replace(/\s/g, ' ') === 'Section 101, Row A, Seats 5 and 6' });
    // A narrow card may wrap the title, but never between a label and its value ("Row / A").
    expect(title.textContent).toBe('Section\u00a0101, Row\u00a0A, Seats\u00a05 and\u00a06');
    expect(screen.getByText('2 tickets, $293.96, order B3F1-C2D4')).toBeInTheDocument();
    expect(screen.getByText('Ready')).toBeInTheDocument();
    expect(screen.getByText(/Signed in as sam@example.com/)).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/me/orders'));
    expect((call![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer access-1' });
  });

  it('tells a guest the tickets live in this browser, with a link to save the account, and shows the empty state', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve((url) => (url.endsWith('/me/orders') ? json({ orders: [] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    expect(await screen.findByRole('heading', { name: 'No tickets yet' })).toBeInTheDocument();
    expect(screen.getByText(/These are saved in this browser only/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Save my account' })).toHaveAttribute('href', '/signup');
    expect(screen.getByRole('button', { name: 'Get in line' })).toBeInTheDocument();
  });

  it('also lists orders this browser saved that the account does not know, such as one bought as an earlier guest', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    localStorage.setItem('onsale.orders', JSON.stringify([{ orderId: ORDER, token: 'tok-1' }]));
    const view = { ...readyOrder, subtotalCents: 25800, feesCents: 3596, failureReason: null, paymentMethod: 'pm_card_visa', tickets: [{ seatId: 's1', code: 'c1' }, { seatId: 's2', code: 'c2' }], ticketsPending: false, ticketsFailed: false };
    const fetchMock = serve((url) => {
      if (url.endsWith('/me/orders')) return json({ orders: [] });
      if (url.endsWith(`/orders/${ORDER}`)) return json(view);
      return undefined;
    });
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    expect(await screen.findByRole('link', { name: 'Show tickets for Section 101, Row A, Seats 5 and 6' })).toHaveAttribute('href', `/orders/${ORDER}`);
    expect(screen.getByText('Ready')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith(`/orders/${ORDER}`));
    expect((call![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer tok-1' });
  });

  it('shows an order once when both the account and this browser know it', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    localStorage.setItem('onsale.orders', JSON.stringify([{ orderId: ORDER, token: 'tok-1' }]));
    const fetchMock = serve((url) => (url.endsWith('/me/orders') ? json({ orders: [readyOrder] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    await screen.findByRole('link', { name: /Show tickets/ });
    expect(screen.getAllByRole('link', { name: /Show tickets/ })).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith(`/orders/${ORDER}`))).toBe(false);
  });

  it('gets in line from the empty state, the way the landing page does', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve((url) => {
      if (url.endsWith('/me/orders')) return json({ orders: [] });
      if (url.endsWith('/queue')) return json({ queueToken: 'q-1', state: 'waiting', position: 3, ahead: 2, etaSeconds: 2, queueSize: 3, letInPerSec: 25 });
      return undefined;
    });
    const router = renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    fireEvent.click(await screen.findByRole('button', { name: 'Get in line' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/queue'));
    expect(JSON.parse(sessionStorage.getItem('onsale.session')!)).toMatchObject({ eventId: 'e1', queueToken: 'q-1' });
  });

  it('filters by status with counts, and searches by order number', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    serve((url) => (url.endsWith('/me/orders') ? json({ orders: [readyOrder, failedOrder] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    fireEvent.click(await screen.findByRole('tab', { name: 'Problems 1' }));
    expect(screen.getByRole('tab', { name: 'All 2' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /See what happened for Section 201, Row F, Seat 1/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Show tickets/ })).toBeNull();
    expect(screen.getByText('Payment refused')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: 'All 2' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Search your orders' }), { target: { value: 'b3f1-c2d4' } });
    const list = screen.getByRole('list');
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(within(list).getByRole('link', { name: /Show tickets/ })).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Search your orders' }), { target: { value: 'nothing like it' } });
    const note = screen.getByText('Nothing matches that.').parentElement!;
    fireEvent.click(within(note).getByRole('button', { name: 'Clear search' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
  });

  it('has a More menu on each order', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    serve((url) => (url.endsWith('/me/orders') ? json({ orders: [readyOrder] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    fireEvent.click(await screen.findByRole('button', { name: 'More for order B3F1-C2D4' }));
    expect(await screen.findByRole('menuitem', { name: 'Copy private link' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Add to calendar' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Try it at the door' })).toBeInTheDocument();
  });

  it('tells an admin what the account can do', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false, 1, 'admin')));
    serve((url) => (url.endsWith('/me/orders') ? json({ orders: [] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    expect(await screen.findByText(/This account is an admin/)).toBeInTheDocument();
  });
});

describe('Order page', { timeout: 15000 }, () => {
  it('opens for the signed-in owner when this browser has no order token', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    const fetchMock = serve((url) =>
      url.includes('/orders/')
        ? json({
            orderId: ORDER,
            eventId: 'e1',
            status: 'paid',
            seats,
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
          })
        : undefined,
    );
    renderAt(`/orders/${ORDER}`, [{ path: '/orders/:orderId', element: <OrderPage /> }]);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /Show the entry code/ })).toHaveLength(2));
    const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/orders/'));
    expect((call![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer access-1' });
  });
});

describe('Sign in and save account', { timeout: 15000 }, () => {
  const fill = (email: string, password: string) => {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: email } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: password } });
  };

  it('signing in sends the guest along, so their tickets come too, then opens My tickets', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    const fetchMock = serve((url) => (url.endsWith('/auth/signin') ? json(session(false, 2)) : undefined));
    const router = renderAt('/signin', [{ path: '/signin', element: <SignInPage /> }]);
    expect(screen.getByRole('tab', { name: 'Sign in' })).toHaveAttribute('aria-selected', 'true');
    fill('sam@example.com', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/tickets'));
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/auth/signin'));
    expect(bodyOf(call![1] as RequestInit)).toEqual({
      email: 'sam@example.com',
      password: 'correct horse',
      guestToken: 'refresh-1',
    });
    expect(loadAuth()?.user.email).toBe('sam@example.com');
  });

  it('goes back to where the visitor came from', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve((url) => (url.endsWith('/auth/signup') ? json(session(false, 2)) : undefined));
    const router = renderAt({ pathname: '/signup', state: { from: '/ops' } }, [
      { path: '/signup', element: <SignUpPage /> },
      { path: '/ops', element: <p>live ops</p> },
    ]);
    expect(screen.getByRole('tab', { name: 'Save this account' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('link', { name: 'Stay a guest' })).toHaveAttribute('href', '/ops');
    fill('sam@example.com', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Save my account' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/ops'));
  });

  it('switches between saving the account and signing in with the tabs', async () => {
    serve(() => undefined);
    renderAt('/signup', [{ path: '/signup', element: <SignUpPage /> }]);
    fireEvent.click(screen.getByRole('tab', { name: 'Sign in' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'current-password');
  });

  it('puts a taken email under the field, in plain words, with the way to sign in instead', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve((url) =>
      url.endsWith('/auth/signup')
        ? json({ error: { code: 'email_taken', message: 'That email already has an account. Sign in instead.' } }, 409)
        : undefined,
    );
    renderAt('/signup', [{ path: '/signup', element: <SignUpPage /> }]);
    fill('sam@example.com', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Save my account' }));
    expect(await screen.findByText(/There’s already an account for that email\./)).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('link', { name: 'Stay a guest' })).toHaveAttribute('href', '/');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in instead.' }));
    expect(screen.getByRole('tab', { name: 'Sign in' })).toHaveAttribute('aria-selected', 'true');
  });

  it('says when an email and password don’t match', async () => {
    serve((url) => (url.endsWith('/auth/signin') ? json({ error: { code: 'invalid_credentials', message: 'That email and password don’t match.' } }, 401) : undefined));
    renderAt('/signin', [{ path: '/signin', element: <SignInPage /> }]);
    fill('sam@example.com', 'wrong one');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('That email and password don’t match. Try again.')).toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows the server’s reason when it refuses for another reason', async () => {
    serve((url) => (url.endsWith('/auth/signin') ? json({ error: { code: 'too_many_attempts', message: 'Too many failed sign-ins. Try again in 15 minutes.' } }, 429) : undefined));
    renderAt('/signin', [{ path: '/signin', element: <SignInPage /> }]);
    fill('sam@example.com', 'correct horse');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many failed sign-ins. Try again in 15 minutes.');
  });

  it('states the password rule before sending anything', async () => {
    const fetchMock = serve(() => undefined);
    renderAt('/signup', [{ path: '/signup', element: <SignUpPage /> }]);
    fill('sam@example.com', 'short');
    fireEvent.click(screen.getByRole('button', { name: 'Save my account' }));
    expect(await screen.findByText('Use at least 8 characters.')).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([u]) => String(u).includes('/auth/'))).toBe(false);
  });

  it('shows the password on request', () => {
    serve(() => undefined);
    renderAt('/signin', [{ path: '/signin', element: <SignInPage /> }]);
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'text');
  });
});
