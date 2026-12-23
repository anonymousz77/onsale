import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AccountMenu } from '../components/AccountMenu';
import { loadAuth } from '../lib/auth';
import { MyTicketsPage } from './MyTicketsPage';
import { OrderPage } from './OrderPage';
import { SignInPage, SignUpPage } from './AuthPages';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const USER = '6f0d1f6e-0000-4000-8000-000000000001';
const ORDER = 'b3f1c2d4-0000-4000-8000-000000000001';
const session = (guest: boolean, n = 1) => ({
  user: { id: USER, email: guest ? null : 'sam@example.com', guest, role: 'user' },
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
  layout: [{ id: '101', name: 'Section 101', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 10, x: 0, y: 0, rotate: 0 }],
};
const seats = [
  { id: 's1', section: '101', row: 'A', number: 5 },
  { id: 's2', section: '101', row: 'A', number: 6 },
];

type Route = (url: string, init?: RequestInit) => Response | undefined;
function serve(route: Route) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(
    async (url, init) => route(String(url), init) ?? json(event),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function renderAt(path: string, routes: { path: string; element: React.ReactNode }[]) {
  const router = createMemoryRouter(
    [...routes, { path: '/me', element: <p>my tickets page</p> }, { path: '/', element: <p>home page</p> }],
    { initialEntries: [path] },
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

describe('My tickets', () => {
  it('lists the user’s orders, newest first, each linking to its tickets', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    const fetchMock = serve((url) =>
      url.endsWith('/me/orders')
        ? json({
            orders: [
              {
                orderId: ORDER,
                eventId: 'e1',
                status: 'paid',
                createdAt: '2026-12-23T10:00:00.000Z',
                totalCents: 29396,
                seats,
                ticketCount: 2,
              },
            ],
          })
        : undefined,
    );
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    const link = await screen.findByRole('link', { name: /Section 101, row A, seats 5, 6/ });
    expect(link).toHaveAttribute('href', `/orders/${ORDER}`);
    expect(screen.getByText('$293.96')).toBeInTheDocument();
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/me/orders'));
    expect((call![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer access-1' });
  });

  it('asks a guest to create an account so the tickets are kept', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve((url) => (url.endsWith('/me/orders') ? json({ orders: [] }) : undefined));
    renderAt('/my', [{ path: '/my', element: <MyTicketsPage /> }]);
    expect(await screen.findByText(/No tickets yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /create an account/i })).toHaveAttribute('href', '/signup');
  });
});

describe('Order page', () => {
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
    await waitFor(() => expect(screen.getAllByRole('img', { name: /Ticket QR code/ })).toHaveLength(2));
    const call = fetchMock.mock.calls.find(([u]) => String(u).includes('/orders/'));
    expect((call![1] as RequestInit).headers).toMatchObject({ authorization: 'Bearer access-1' });
  });
});

describe('Sign in and sign up', () => {
  it('signing in sends the guest along, so their tickets come too, then opens My tickets', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    const fetchMock = serve((url) => (url.endsWith('/auth/signin') ? json(session(false, 2)) : undefined));
    const router = renderAt('/signin', [{ path: '/signin', element: <SignInPage /> }]);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/me'));
    const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/auth/signin'));
    expect(bodyOf(call![1] as RequestInit)).toEqual({
      email: 'sam@example.com',
      password: 'correct horse',
      guestToken: 'refresh-1',
    });
    expect(loadAuth()?.user.email).toBe('sam@example.com');
  });

  it('shows the server’s reason when sign-up is refused', async () => {
    serve((url) =>
      url.endsWith('/auth/signup')
        ? json({ error: { code: 'email_taken', message: 'An account with this email already exists.' } }, 409)
        : undefined,
    );
    renderAt('/signup', [{ path: '/signup', element: <SignUpPage /> }]);
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'sam@example.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByText('An account with this email already exists.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Continue as a guest/ })).toHaveAttribute('href', '/');
  });
});

describe('Account menu', () => {
  it('a guest is offered an account; an account sees its email, id and sign out everywhere', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    serve(() => undefined);
    renderAt('/x', [{ path: '/x', element: <AccountMenu /> }]);
    expect(screen.getByText('Guest')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Save your tickets: create an account' })).toHaveAttribute('href', '/signup');
    expect(screen.queryByRole('button', { name: 'Sign out everywhere' })).not.toBeInTheDocument();
  });

  it('signing out forgets the user', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    serve(() => undefined);
    renderAt('/x', [{ path: '/x', element: <AccountMenu /> }]);
    expect(screen.getByText('sam@example.com')).toBeInTheDocument();
    expect(screen.getByText(USER)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(loadAuth()).toBeNull();
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument();
  });
});
