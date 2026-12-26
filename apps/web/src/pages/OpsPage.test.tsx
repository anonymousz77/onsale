import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Stats } from '../lib/api';
import { OpsPage } from './OpsPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '',
  onsaleAt: '',
  layout: [],
  rules: { holdSeconds: 300, passSeconds: 600, maxSeats: 8, admitPerSecond: 25 },
};

type Over = {
  demo?: boolean;
  sold?: number;
  oversold?: number;
  waiting?: number;
  active?: number;
  admitted?: number;
  bots?: number;
  runTotal?: number;
  nextRunAt?: number | null;
  maxBots?: number;
};
const stats = (o: Over = {}): Stats => ({
  queue: { waiting: o.waiting ?? 0, active: o.active ?? 0, joined: 612, admitted: o.admitted ?? 0, abandoned: 14, admitRatePerSec: 25, maxActive: 400 },
  sales: {
    paidOrders: 120,
    failedOrders: 9,
    pendingOrders: 3,
    revenueCents: 5_120_400,
    ticketsSold: o.sold ?? 404,
    oversold: o.oversold ?? 0,
    capacity: 696,
    held: 41,
  },
  simulator: {
    activeBots: o.bots ?? 0,
    runTotal: o.runTotal ?? 0,
    nextRunAt: o.nextRunAt ?? null,
    enabled: o.demo ?? true,
    maxBots: o.maxBots ?? 300,
  },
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

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;

/** Every call goes through here; `next` decides what the stats endpoint says on each poll. */
function show(next: () => Stats | Error, extra?: Handler) {
  const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    const u = String(url);
    const custom = extra?.(u, init);
    if (custom) return custom;
    if (u.endsWith('/stats')) {
      const s = next();
      if (s instanceof Error) throw s;
      return json({ ...s, generatedAt: Date.now() });
    }
    if (u.endsWith('/reset')) return json({ ok: true });
    if (u.endsWith('/simulate')) return json({ spawned: JSON.parse(String(init?.body)).bots });
    if (u.endsWith('/auth/guest'))
      return json({
        user: { id: 'g1', email: null, guest: true, role: 'user' },
        userAccessToken: 'guest-1',
        accessExpiresAt: Date.now() + 600_000,
        refreshToken: 'refresh-g',
      });
    if (u.endsWith('/queue')) return json({ queueToken: 'q-1', state: 'waiting', position: 9, ahead: 8, etaSeconds: 4, queueSize: 9, letInPerSec: 25 });
    return json(event);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/ops']}>
        <Routes>
          <Route path="/ops" element={<OpsPage />} />
          <Route path="/queue" element={<p>The line page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}
const calls = (f: ReturnType<typeof show>, end: string) => f.mock.calls.filter(([u]) => String(u).endsWith(end));

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('Live ops numbers', () => {
  it('shows all twelve numbers from the API, in four groups', async () => {
    show(() => stats());
    expect(await screen.findByRole('heading', { name: '0 seats sold twice' }, { timeout: 12_000 })).toBeInTheDocument();
    for (const g of ['The line', 'The floor', 'The till', 'The crowd']) expect(screen.getByRole('heading', { name: g })).toBeInTheDocument();
    const row = (name: string) => screen.getByText(name).closest('.op-row') as HTMLElement;
    expect(within(row('Waiting in line')).getByText('0')).toBeInTheDocument();
    expect(within(row('Left the line')).getByText('14')).toBeInTheDocument();
    expect(within(row('Seats in carts')).getByText('41')).toBeInTheDocument();
    expect(within(row('Tickets sold')).getByText('404')).toBeInTheDocument();
    expect(within(row('Revenue')).getByText('$51,204')).toBeInTheDocument();
    expect(within(row('Payments in limbo')).getByText('3')).toBeInTheDocument();
    expect(within(row('Joined in total')).getByText('612')).toBeInTheDocument();
    for (const name of ['Let in each second', 'Shopping now', 'Sold each second', 'Simulated buyers']) expect(row(name)).toBeInTheDocument();
    // The first test pays for loading the page and the kit, which is slow while the whole suite runs at once.
  }, 15_000);

  it('writes each number as a term and its value, with nothing else directly inside the list', async () => {
    show(() => stats());
    await screen.findByRole('heading', { name: '0 seats sold twice' }, { timeout: 12_000 });
    const groups = [...document.querySelectorAll('.op-group dl > div')];
    expect(groups).toHaveLength(11); // the twelfth number is the heading
    for (const g of groups) expect([...g.children].map((c) => c.tagName)).toEqual(['DT', 'DD']);
    const row = screen.getByText('Waiting in line').closest('.op-row') as HTMLElement;
    expect(within(row).getByRole('term')).toHaveTextContent('Waiting in line');
    expect(within(row).getByRole('definition')).toHaveTextContent('0');
  });

  it('draws three bars by number of owners, the third empty with its 0', async () => {
    show(() => stats({ sold: 404 }));
    const bars = await screen.findByRole('list', { name: 'Seats by number of owners' });
    const items = within(bars).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual(['292No owner yet', '404One owner', '0Two or more']);
    expect(items[2]).not.toHaveAttribute('data-bad');
  });

  it('turns the third bar solid red with the count if a seat is ever sold twice', async () => {
    show(() => stats({ sold: 406, oversold: 2 }));
    expect(await screen.findByRole('heading', { name: '2 seats sold twice' })).toBeInTheDocument();
    const items = within(screen.getByRole('list', { name: 'Seats by number of owners' })).getAllByRole('listitem');
    expect(items[2]).toHaveAttribute('data-bad');
    expect(items[2]).toHaveTextContent('2Two or more');
  });

  it('shows skeleton rows while the first numbers load', async () => {
    show(() => stats(), (u) => (u.endsWith('/stats') ? new Promise<Response>(() => undefined) : undefined));
    await waitFor(() => expect(document.querySelectorAll('.op-board [aria-busy="true"]').length).toBe(11));
  });

  it('draws a trend from successive polls and keeps the numbers when the connection drops', async () => {
    let n = 0;
    show(() => {
      n++;
      if (n <= 2) return stats({ waiting: 100 + n * 10, admitted: n * 25 });
      return new TypeError('Failed to fetch');
    });
    // While people are waiting it polls every second.
    await waitFor(() => expect(screen.getByRole('img', { name: /Waiting in line.*latest 120/ })).toBeInTheDocument(), { timeout: 3000 });
    expect(screen.getByRole('img', { name: /Waiting in line/ }).querySelector('polyline')!.getAttribute('points')!.split(' ')).toHaveLength(2);
    expect(await screen.findByText(/Last update \d\d:\d\d:\d\d\. Trying again\./, undefined, { timeout: 3000 })).toBeInTheDocument();
    const row = screen.getByText('Waiting in line').closest('.op-row') as HTMLElement;
    expect(within(row).getByText('120')).toBeInTheDocument();
  });
});

describe('Live ops controls', () => {
  it('outside the demo, someone who is not an admin sees no reset or release buttons', async () => {
    signedIn('user');
    show(() => stats({ demo: false }));
    await screen.findByRole('heading', { name: '0 seats sold twice' });
    expect(screen.queryByRole('button', { name: /reset/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Release/ })).not.toBeInTheDocument();
    expect(screen.getByText('Only an admin can release buyers or reset the sale here.')).toBeInTheDocument();
  });

  it('in the demo, offers the slider capped at the server’s maximum, and releases that many', async () => {
    const f = show(() => stats({ maxBots: 200 }));
    const slider = await screen.findByRole('slider', { name: 'How many buyers?' });
    expect(slider).toHaveAttribute('max', '200');
    expect(slider).toHaveAttribute('min', '10');
    fireEvent.click(screen.getByRole('button', { name: 'Release 200 buyers' }));
    await waitFor(() => expect(calls(f, '/simulate')).toHaveLength(1));
    expect(JSON.parse(String(calls(f, '/simulate')[0]![1]?.body))).toEqual({ bots: 200 });
  });

  it('fills the button one real step at a time: sent, then buyers finished out of the total, then a tick', async () => {
    let s = stats();
    show(() => s);
    const release = await screen.findByRole('button', { name: 'Release 250 buyers' });
    s = stats({ runTotal: 250, bots: 238, waiting: 180 });
    fireEvent.click(release);
    expect(await screen.findByText('238 buyers still at it', { selector: '.fb-label' })).toBeInTheDocument();
    expect(screen.getByRole('slider')).toBeDisabled();
    s = stats({ nextRunAt: Date.now() + 160_000 });
    expect(await screen.findByText('All 250 are through', { selector: '.fb-label' }, { timeout: 3000 })).toBeInTheDocument();
  });

  it('shows another visitor’s run with the slider off, and offers to get in line with them', async () => {
    show(() => stats({ runTotal: 300, bots: 120, waiting: 150 }));
    expect(await screen.findByText('120 buyers still at it', { selector: '.fb-label' })).toBeInTheDocument();
    expect(screen.getByRole('slider')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Get in line with them' }));
    expect(await screen.findByText('The line page')).toBeInTheDocument();
  });

  it('counts down to the real cooldown end and will not release before it', async () => {
    const f = show(() => stats({ nextRunAt: Date.now() + 160_000 }));
    const button = await screen.findByRole('button', { name: /Next crowd in 2:(40|39)/ });
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(calls(f, '/simulate')).toHaveLength(0);
  });

  it('says why a release was refused, in plain words', async () => {
    show(
      () => stats(),
      (u) =>
        u.endsWith('/simulate')
          ? json({ error: { code: 'simulator_running', message: 'A crowd is already on its way. Watch it sell out first.' } }, 409)
          : undefined,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Release 250 buyers' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('A crowd is already on its way. Watch it sell out first.');
  });

  it('when sold out, the release is off and anyone in the demo may hold to reset', async () => {
    const f = show(() => stats({ sold: 696 }));
    expect(await screen.findByRole('button', { name: 'Sold out' })).toBeDisabled();
    const reset = screen.getByRole('button', { name: 'Hold to reset the sale' });
    // A screen reader's bare click asks once more instead of asking for a hold.
    fireEvent.click(reset);
    fireEvent.click(reset);
    await waitFor(() => expect(calls(f, '/reset')).toHaveLength(1));
    expect(calls(f, '/reset')[0]![1]?.headers).not.toHaveProperty('authorization');
    expect(await screen.findByText('Reset. The sale is open again.')).toBeInTheDocument();
  });

  it('in the demo, the reset is not offered before 90% is sold', async () => {
    show(() => stats({ sold: 600 }));
    await screen.findByRole('button', { name: 'Release 250 buyers' });
    expect(screen.queryByRole('button', { name: /reset/i })).not.toBeInTheDocument();
  });

  it('an admin resets with their password and user token', async () => {
    signedIn('admin');
    const f = show(() => stats({ demo: false, sold: 10 }));
    const reset = await screen.findByRole('button', { name: 'Hold to reset the sale' });
    expect(reset).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your admin password'), { target: { value: 'pw-1' } });
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    fireEvent.click(reset);
    await waitFor(() => expect(calls(f, '/reset')).toHaveLength(1));
    const [, init] = calls(f, '/reset')[0]!;
    expect(init?.headers).toMatchObject({ authorization: 'Bearer access-1' });
    expect(JSON.parse(String(init?.body))).toEqual({ password: 'pw-1' });
  });

  it('an admin releases the crowd with their password, outside the demo', async () => {
    signedIn('admin');
    const f = show(() => stats({ demo: false }));
    const release = await screen.findByRole('button', { name: 'Release 250 buyers' });
    expect(release).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Your admin password'), { target: { value: 'pw-2' } });
    await act(async () => fireEvent.click(release));
    await waitFor(() => expect(calls(f, '/simulate')).toHaveLength(1));
    const [, init] = calls(f, '/simulate')[0]!;
    expect(init?.headers).toMatchObject({ authorization: 'Bearer access-1' });
    expect(JSON.parse(String(init?.body))).toEqual({ bots: 250, password: 'pw-2' });
  });

  it('links to the load-test results in the repository', async () => {
    show(() => stats());
    const link = await screen.findByRole('link', { name: 'k6 load-test results' });
    expect(link).toHaveAttribute('href', 'https://github.com/anonymousz77/onsale/tree/main/load');
  });
});
