import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OpsPage } from './OpsPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live',
  venue: 'Arena',
  startsAt: '',
  onsaleAt: '',
  layout: [],
};
const stats = (demo: boolean) => ({
  queue: { waiting: 0, active: 0, joined: 0, admitted: 0, abandoned: 0, admitRatePerSec: 25, maxActive: 400 },
  sales: {
    paidOrders: 0,
    failedOrders: 0,
    pendingOrders: 0,
    revenueCents: 0,
    ticketsSold: 10,
    oversold: 0,
    capacity: 696,
    held: 0,
  },
  simulator: { activeBots: 0, enabled: demo, maxBots: 500 },
  generatedAt: Date.now(),
});
const signedIn = (role: 'user' | 'admin') =>
  localStorage.setItem(
    'onsale.auth',
    JSON.stringify({
      user: { id: 'u1', email: 'ops@example.com', guest: false, role },
      userAccessToken: 'access-1',
      accessExpiresAt: Date.now() + 600_000,
      refreshToken: 'refresh-1',
    }),
  );

function show(demo: boolean) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
    const u = String(url);
    if (u.endsWith('/stats')) return json(stats(demo));
    if (u.endsWith('/reset')) return json({ ok: true });
    return json(event);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <OpsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Ops controls', () => {
  it('outside the demo, someone who is not an admin sees no reset or simulator buttons', async () => {
    signedIn('user');
    show(false);
    await screen.findByText('Live onsale');
    expect(screen.queryByRole('button', { name: /Reset the onsale/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
  });

  it('an admin resets with their password and user token', async () => {
    signedIn('admin');
    const fetchMock = show(false);
    const reset = await screen.findByRole('button', { name: 'Reset the onsale' });
    expect(reset).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your password (admin)'), { target: { value: 'pw-1' } });
    fireEvent.click(reset);
    await waitFor(() => expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith('/reset'))).toBe(true));
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/reset'))!;
    expect(init?.headers).toMatchObject({ authorization: 'Bearer access-1' });
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'pw-1' });
  });
});
