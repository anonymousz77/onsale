import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { demoSeats } from '../../../api/src/db/demoLayout';
import { allInPrice } from '../../../api/src/checkout/pricing';
import { LandingPage } from './LandingPage';
import { MODEL_SEATS, countedStates, spokenTime, withModel } from './landing/sale';

// The whole page renders in each test (event, catalog of 696 seats, stats); give a busy machine room.
vi.setConfig({ testTimeout: 20_000 });
configure({ asyncUtilTimeout: 5_000 });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-19T12:00:00.000Z',
  onsaleAt: '2026-12-20T20:00:00.000Z',
  layout: [],
  rules: { holdSeconds: 180, passSeconds: 600, maxSeats: 8, admitPerSecond: 25 },
};
const catalog = { seats: demoSeats().map((s, i) => ({ id: `seat-${i}`, section: s.section, row: s.row, number: s.number, priceCents: allInPrice(s.priceCents) })) };
const stats = ({ sold = 404, waiting = 180, capacity = 696, admitted = 0 } = {}) => ({
  queue: { waiting, active: 0, joined: 0, admitted, abandoned: 0, admitRatePerSec: 25, maxActive: 400 },
  sales: { paidOrders: 0, failedOrders: 0, pendingOrders: 0, revenueCents: 0, ticketsSold: sold, oversold: 0, capacity, held: 0 },
  simulator: { activeBots: 0, runTotal: 0, nextRunAt: null, enabled: true, maxBots: 300 },
  generatedAt: Date.now(),
});
const availability = { states: 'a'.repeat(696), available: 696, sold: 0, generatedAt: Date.now() };
const guest = { user: { id: 'u1', email: null, guest: true, role: 'user' }, userAccessToken: 'access-1', accessExpiresAt: Date.now() + 600_000, refreshToken: 'refresh-1' };

type Handler = (url: string, init?: RequestInit) => Response | Promise<Response> | undefined;
let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

function show({ numbers = stats(), extra, state }: { numbers?: ReturnType<typeof stats>; extra?: Handler; state?: unknown } = {}) {
  fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    const u = String(url);
    const special = await extra?.(u, init);
    if (special) return special;
    if (u.endsWith('/events/midnight-signal-live')) return json(event);
    if (u.endsWith('/stats')) return json(numbers);
    if (u.endsWith('/seats')) return json(catalog);
    if (u.endsWith('/availability')) return json(availability);
    if (u.endsWith('/auth/guest')) return json(guest, 201);
    if (u.endsWith('/queue')) return json({ queueToken: 'queue-1', state: 'waiting', position: 1, ahead: 0, etaSeconds: 0, queueSize: 1, letInPerSec: 25 });
    return json({ error: { code: 'not_found', message: 'Not found' } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[{ pathname: '/', state }]}>
        <Routes>
          <Route path="/" element={<LandingPage />} />
          <Route path="/queue" element={<p>The line page</p>} />
          <Route path="/seats" element={<p>The seats page</p>} />
          <Route path="/ops" element={<p>The live ops page</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
const card = () => screen.getByRole('heading', { level: 2, name: /Tickets on sale now|Sold out/ }).closest('section')!;
const calls = (end: string) => fetchMock.mock.calls.filter(([u]) => String(u).endsWith(end));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

describe('Landing: the first screen', () => {
  it('shows a skeleton while the event loads, and says so to screen readers', () => {
    show({ extra: (u) => (u.endsWith('/events/midnight-signal-live') ? new Promise<Response>(() => undefined) : undefined) });
    expect(screen.getByRole('heading', { name: 'Loading the event…' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Get in line' })).not.toBeInTheDocument();
  });

  it('keeps the price line’s place while the prices load, so the card does not grow when they arrive', async () => {
    show({ extra: (u) => (u.endsWith('/seats') ? new Promise<Response>(() => undefined) : undefined) });
    await screen.findByText('404 of 696 sold');
    const held = card().querySelector('.bp-from');
    expect(held).not.toBeNull();
    expect(held).toHaveAttribute('aria-hidden', 'true');
    expect(held).toHaveTextContent('');
  });

  it('prints the act, the venue and the real date, and the sale from the API', async () => {
    show();
    expect(await screen.findByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeInTheDocument();
    expect(screen.getByText(/at Harbourfront Arena/)).toHaveTextContent('Live in concert at Harbourfront Arena, Tuesday, January 19');
    await screen.findByText('404 of 696 sold');
    const c = within(card());
    expect(c.getByText('180 people waiting in line')).toBeInTheDocument();
    // The cheapest all-in price in the catalog: $69 face value plus fees.
    expect(await c.findByText('From $79.78, fees included')).toBeInTheDocument();
    expect(c.getByRole('progressbar', { name: 'Seats sold' })).toHaveAttribute('aria-valuenow', '404');
    expect(c.getByRole('button', { name: 'Get in line' })).toBeInTheDocument();
    expect(c.getByRole('link', { name: 'Watch it sell' })).toHaveAttribute('href', '/ops');
  });

  it('flies flag P and names the tab after the act', async () => {
    show();
    await screen.findByText('404 of 696 sold');
    await waitFor(() => expect(document.title).toBe('Midnight Signal at Harbourfront Arena · onsale'));
    expect(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!.href).toMatch(/\/flags\/p\.svg$/);
  });

  it('after leaving the line, says so under flag O for four seconds, then flies P again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show({ state: { left: true } });
      const icon = () => document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!.href;
      expect(await screen.findByText('You left the line.')).toHaveAttribute('role', 'status');
      await waitFor(() => expect(icon()).toMatch(/\/flags\/o\.svg$/));
      await act(() => vi.advanceTimersByTimeAsync(4100));
      expect(screen.queryByText('You left the line.')).not.toBeInTheDocument();
      await waitFor(() => expect(icon()).toMatch(/\/flags\/p\.svg$/));
    } finally {
      vi.useRealTimers();
    }
  });

  it('says so when nobody is waiting', async () => {
    show({ numbers: stats({ waiting: 0 }) });
    expect(await screen.findByText('Nobody in line. You’d walk straight in.')).toBeInTheDocument();
  });

  it('when sold out: flag N, the words, and a way to see how it sold instead of the line', async () => {
    show({ numbers: stats({ sold: 696, waiting: 0 }) });
    expect(await screen.findByRole('heading', { name: 'Sold out' })).toBeInTheDocument();
    expect(screen.getByText('All 696 seats have gone. The demo puts them back on sale by itself soon.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Get in line' })).not.toBeInTheDocument();
    await waitFor(() => expect(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!.href).toMatch(/\/flags\/n\.svg$/));
    fireEvent.click(screen.getByRole('button', { name: 'See how it sold' }));
    expect(await screen.findByText('The live ops page')).toBeInTheDocument();
  });

  it('keeps the last numbers when they stop coming, and says when they were from', async () => {
    const client = show();
    await screen.findByText('404 of 696 sold');
    fetchMock.mockImplementation(async (url) => (String(url).endsWith('/stats') ? json({ error: { code: 'down', message: 'Down' } }, 503) : json(availability)));
    await act(() => client.refetchQueries({ queryKey: ['stats', 'e1'] }));
    expect(await screen.findByText(/^Last update \d\d:\d\d\. Trying again\.$/)).toBeInTheDocument();
    expect(screen.getByText('404 of 696 sold')).toBeInTheDocument();
  });

  it('shows the waking state when the event still fails after the box office woke', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      show({ extra: (u) => (u.endsWith('/events/midnight-signal-live') ? json({ error: { code: 'down', message: 'Down' } }, 503) : undefined) });
      // useEvent retries patiently (1, 2, 4 and 8 seconds) before it gives up.
      for (let i = 0; i < 12; i++) await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(await screen.findByRole('heading', { name: 'The box office is waking up' })).toBeInTheDocument();
      // It stays up while it keeps trying, then hands over to the page by itself.
      await act(() => vi.advanceTimersByTimeAsync(6_000));
      expect(screen.getByRole('heading', { name: 'The box office is waking up' })).toBeInTheDocument();
      const failing = fetchMock.getMockImplementation()!;
      fetchMock.mockImplementation(async (url, init) => (String(url).endsWith('/events/midnight-signal-live') ? json(event) : failing(url, init)));
      for (let i = 0; i < 12; i++) await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(await screen.findByRole('heading', { level: 1, name: 'Midnight Signal' })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('Landing: getting in line', () => {
  it('joins as a guest, keeps the queue token for this tab and goes to the line', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Get in line' }));
    expect(await screen.findByText('The line page')).toBeInTheDocument();
    expect(calls('/auth/guest')).toHaveLength(1);
    const [, init] = calls('/events/e1/queue')[0]!;
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer access-1');
    expect(JSON.parse(sessionStorage.getItem('onsale.session')!)).toEqual({ eventId: 'e1', queueToken: 'queue-1' });
  });

  it('says what went wrong when joining fails, and stays', async () => {
    show({ extra: (u) => (u.endsWith('/events/e1/queue') ? json({ error: { code: 'limit', message: 'You already have 8 seats for this event.' } }, 409) : undefined) });
    fireEvent.click(await screen.findByRole('button', { name: 'Get in line' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You already have 8 seats for this event.');
    expect(screen.getByRole('button', { name: 'Get in line' })).toBeInTheDocument();
  });

  it('with a place already, goes back to it without joining again', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'queue-9' }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Back to your place' }));
    expect(await screen.findByText('The line page')).toBeInTheDocument();
    expect(calls('/events/e1/queue')).toHaveLength(0);
  });

  it('with seats held on a pass that is still good, goes back to the seats', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'queue-9', accessToken: 'pass-1', accessExpiresAt: Date.now() + 300_000 }));
    show({ extra: (u) => (u.endsWith('/events/e1/cart') ? json({ seatIds: ['seat-1', 'seat-2'], expiresAt: Date.now() + 200_000, remaining: 6 }) : undefined) });
    fireEvent.click(await screen.findByRole('button', { name: 'Back to your seats' }));
    expect(await screen.findByText('The seats page')).toBeInTheDocument();
  });
});

describe('Landing: the three stops', () => {
  it('refreshing in the model line never moves you from place 38', async () => {
    show();
    const btn = await screen.findByRole('button', { name: 'Refresh the page' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    const stop = btn.closest('section')!;
    expect(within(stop).getByText('refreshes').nextSibling).toHaveTextContent('2');
    expect(within(stop).getByText('still your place').nextSibling).toHaveTextContent('38');
  });

  it('holds for the real hold time, and nobody else ever gets your seats', async () => {
    show();
    expect(await screen.findByText(/They’re yours for 3 minutes\./)).toBeInTheDocument();
    const btn = screen.getByRole('button', { name: 'Let someone else try them' });
    fireEvent.click(btn);
    fireEvent.click(btn);
    fireEvent.click(btn);
    const stop = btn.closest('section')!;
    expect(within(stop).getByText('people tried').nextSibling).toHaveTextContent('3');
    expect(within(stop).getByText('got your seats').nextSibling).toHaveTextContent('0');
  });

  it('charges once however often Pay is pressed, for the real price of the four seats', async () => {
    show();
    // Section 103, row A, seats 7 to 10: $129 face value each, $146.98 with fees.
    const pay = await screen.findByRole('button', { name: 'Pay $587.92' });
    fireEvent.click(pay);
    fireEvent.click(pay);
    fireEvent.click(pay);
    const stop = pay.closest('section')!;
    expect(within(stop).getByText('presses').nextSibling).toHaveTextContent('3');
    expect(within(stop).getByText('charge').nextSibling).toHaveTextContent('1');
  });

  it('reaching a stop with the keyboard flies its flag, and leaving it brings P back', async () => {
    show();
    const icon = () => document.querySelector<HTMLLinkElement>('link[rel~="icon"]')!.href;
    fireEvent.focus(await screen.findByRole('button', { name: 'Let someone else try them' }));
    await waitFor(() => expect(icon()).toMatch(/\/flags\/x\.svg$/));
    fireEvent.focus(screen.getByRole('button', { name: /^Pay/ }));
    await waitFor(() => expect(icon()).toMatch(/\/flags\/c\.svg$/));
    fireEvent.focus(screen.getByRole('button', { name: 'Get in line' }));
    await waitFor(() => expect(icon()).toMatch(/\/flags\/p\.svg$/));
  });

  it('labels every stop as a model', async () => {
    show();
    await screen.findByRole('button', { name: 'Refresh the page' });
    expect(screen.getAllByText('A small model running in your browser. The real one works the same way, on the server.')).toHaveLength(3);
  });

  it('ends with how it is built and the load test', async () => {
    show();
    expect(await screen.findByRole('heading', { name: 'See how it’s built' })).toBeInTheDocument();
    expect(screen.getByText('2,000 buyers and 2,000 visitors arrived at once. 0 seats were sold twice.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Architecture notes' })).toHaveAttribute('href', expect.stringMatching(/docs\/ARCHITECTURE\.md$/));
    expect(screen.getByRole('link', { name: 'Load-test results' })).toHaveAttribute('href', expect.stringMatching(/load\/README\.md$/));
  });
});

describe('Landing: the arena it draws', () => {
  it('the hold model holds four seats and seats one more person for each try, never on your four', () => {
    const live = countedStates(0);
    const out = withModel(live, 3);
    expect(MODEL_SEATS.map((i) => out[i])).toEqual(['held', 'held', 'held', 'held']);
    expect(out.filter((s) => s === 'sold')).toHaveLength(3);
    expect(live.every((s) => s === 'available')).toBe(true);
  });

  it('without a seat map, seats exactly the real number sold', () => {
    expect(countedStates(404).filter((s) => s === 'sold')).toHaveLength(404);
    expect(countedStates(404)).toEqual(countedStates(404));
  });

  it('says the hold time the way a person would', () => {
    expect(spokenTime(300)).toBe('5 minutes');
    expect(spokenTime(60)).toBe('1 minute');
    expect(spokenTime(90)).toBe('90 seconds');
  });
});
