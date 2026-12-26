import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_LAYOUT, demoSeats } from '../../../api/src/db/demoLayout';
import { ApiError } from '../lib/api';
import { loadOrderToken } from '../lib/orderTokens';
import { SeatsPage } from './SeatsPage';
import { clock, limitText, payOutcome, seatState } from './seats/model';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const allIn = (face: number) => face + Math.floor((face * 1200 + 5000) / 10000) + 250;

const EVENT = 'e1';
const event = {
  id: EVENT,
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-20T19:00:00.000Z',
  onsaleAt: '2026-12-20T19:00:00.000Z',
  layout: DEMO_LAYOUT,
  rules: { holdSeconds: 300, passSeconds: 600, maxSeats: 8, admitPerSecond: 25 },
};
/** The real seed, with the all-in prices the API sends. */
const catalog = demoSeats().map((s, i) => ({ id: `seat-${i}`, section: s.section, row: s.row, number: s.number, priceCents: allIn(s.priceCents) }));
const at = (section: string, row: string, n: number) => catalog.find((s) => s.section === section && s.row === row && s.number === n)!;
const allOpen = 'a'.repeat(catalog.length);

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
type Handler = (c: Call) => Response | undefined | Promise<Response | undefined>;

function setup({ cart = { seatIds: [] as string[], expiresAt: null as number | null, remaining: 8 }, states = allOpen, token = 'pass-1', extra }: { cart?: { seatIds: string[]; expiresAt: number | null; remaining: number }; states?: string; token?: string | null; extra?: Handler } = {}) {
  sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: EVENT, queueToken: 'q1', ...(token ? { accessToken: token, accessExpiresAt: Date.now() + 540_000 } : {}) }));
  const calls: Call[] = [];
  const state = { cart: { ...cart } };
  const fetchMock = vi.fn(async (input: string, init: RequestInit = {}) => {
    const url = String(input), method = init.method ?? 'GET';
    const c: Call = { url, method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const custom = await extra?.(c);
    if (custom) return custom;
    if (url.endsWith('/events/midnight-signal-live')) return json(event);
    if (url.endsWith(`/events/${EVENT}/seats`)) return json({ seats: catalog });
    if (url.endsWith('/availability')) return json({ states, available: catalog.length, sold: 0, generatedAt: Date.now() });
    if (url.endsWith('/cart') && method === 'GET') return json(state.cart);
    if (url.endsWith('/cart') && method === 'PUT') {
      const ids = (c.body as { seatIds: string[] }).seatIds;
      state.cart = { ...state.cart, seatIds: ids, expiresAt: ids.length ? Date.now() + 300_000 : null };
      return json({ seatIds: ids, expiresAt: state.cart.expiresAt });
    }
    if (url.endsWith('/queue/leave')) return json({ released: 2 });
    if (url.includes('/orders/')) return json({ ticketsPending: false, tickets: [{}, {}] });
    return json({ error: { code: 'not_found', message: url } }, 404);
  });
  vi.stubGlobal('fetch', fetchMock);
  const router = createMemoryRouter(
    [
      { path: '/seats', element: <SeatsPage /> },
      { path: '/', element: <p>Landing</p> },
      { path: '/queue', element: <p>The line</p> },
      { path: '/orders/:id', element: <p>Order page</p> },
    ],
    { initialEntries: ['/seats'] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <div id="say" />
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { calls, router, state };
}

/** Pick seats from the List, the same seats as full-size buttons. */
async function pickFromList(...names: RegExp[]) {
  fireEvent.click(await screen.findByRole('tab', { name: 'List' }));
  const list = document.querySelector<HTMLElement>('.sx-list')!;
  const sec = within(list).getByText('Section 103').closest('details')!;
  if (!sec.open) {
    sec.open = true;
    fireEvent(sec, new Event('toggle'));
  }
  for (const n of names) fireEvent.click(await within(sec).findByRole('button', { name: n }));
}
const seat103 = (n: number) => new RegExp(`^Section 103, Row D, Seat ${n}, `);

async function holdTwo() {
  await pickFromList(seat103(8), seat103(9));
  fireEvent.click(screen.getByRole('button', { name: 'Hold these 2 seats' }));
  return screen.findByRole('heading', { name: 'Pay for your seats' });
}

vi.setConfig({ testTimeout: 30_000 });

describe('SeatsPage', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('reads the seats, the map and the cart with the pass from the line, and shows the time left to shop', async () => {
    const { calls } = setup();
    expect(await screen.findByRole('heading', { name: 'Choose your seats' })).toBeInTheDocument();
    expect(screen.getByText('left to shop')).toBeInTheDocument();
    expect(screen.getByText(/^0(8|9):\d\d$/)).toBeInTheDocument();
    expect(screen.getByText('Nothing picked yet. Choose a seat in the arena, or let us find some.')).toBeInTheDocument();
    const cartCall = calls.find((c) => c.url.endsWith('/cart'))!;
    expect(cartCall.headers.authorization).toBe('Bearer pass-1');
    await waitFor(() => expect(document.title).toBe('Choose your seats · onsale'));
  });

  it('says the seats are loading where the arena will be, not only to screen readers', async () => {
    setup({ extra: (c) => (c.url.endsWith('/availability') ? new Promise<Response>(() => {}) : undefined) });
    const wait = await screen.findByRole('status');
    expect(wait).toHaveTextContent('Loading the seats…');
    expect(wait).not.toHaveClass('sr');
  });

  it('goes back to the start without a pass from the line', async () => {
    const { router } = setup({ token: null });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });

  it('picks and unpicks seats, prices fees included, and holds them all at once with PUT cart', async () => {
    const { calls } = setup();
    await pickFromList(seat103(8), seat103(9), seat103(10));
    fireEvent.click(within(document.querySelector<HTMLElement>('.sx-list')!).getByRole('button', { name: seat103(10) }));
    const list = screen.getByRole('list', { name: 'Your seats' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
    expect(within(list).getAllByText('$146.98')).toHaveLength(2);
    expect(screen.getAllByText('$293.96').length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('button', { name: 'Hold these 2 seats' }));
    const heading = await screen.findByRole('heading', { name: 'Pay for your seats' });
    const put = calls.find((c) => c.method === 'PUT')!;
    expect(put.body).toEqual({ seatIds: [at('103', 'D', 8).id, at('103', 'D', 9).id] });
    expect(put.headers.authorization).toBe('Bearer pass-1');
    await waitFor(() => expect(heading).toHaveFocus());
    expect(screen.getByText('held for you')).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('Pay for your seats · onsale'));
  });

  it('stops at the allowance the server gives, and says why', async () => {
    setup({ cart: { seatIds: [], expiresAt: null, remaining: 2 } });
    await pickFromList(seat103(1), seat103(2), seat103(3));
    expect(within(screen.getByRole('list', { name: 'Your seats' })).getAllByRole('listitem')).toHaveLength(2);
    expect(await screen.findByText('You can take 2 more seats. 8 seats is the most one person can take.')).toBeInTheDocument();
  });

  it('refuses a ninth seat with the real limit', async () => {
    setup();
    await pickFromList(...[1, 2, 3, 4, 5, 6, 7, 8, 9].map(seat103));
    expect(within(screen.getByRole('list', { name: 'Your seats' })).getAllByRole('listitem')).toHaveLength(8);
    expect(await screen.findByText('8 seats is the most one person can take.')).toHaveFocus();
  });

  it('names the seat someone else held first and keeps the other one', async () => {
    setup({
      extra: (c) =>
        c.method === 'PUT' ? json({ error: { code: 'seat_held', message: 'Someone else is holding that seat right now.', seatId: at('103', 'D', 9).id } }, 409) : undefined,
    });
    await pickFromList(seat103(8), seat103(9));
    fireEvent.click(screen.getByRole('button', { name: 'Hold these 2 seats' }));
    expect(await screen.findByText('Someone else got Section 103, Row D, Seat 9 first. Your other seat is still picked.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Your seats' })).getAllByRole('listitem')).toHaveLength(1);
  });

  it('pays once for a double press: one key, order token saved, then the order page', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { calls, router } = setup({
      extra: async (c) => {
        if (!c.url.endsWith('/checkout')) return undefined;
        await gate;
        return json({ orderId: 'o-1', status: 'paid', seatIds: [at('103', 'D', 8).id, at('103', 'D', 9).id], subtotalCents: 25800, feesCents: 3596, totalCents: 29396, paymentReference: 'r', orderToken: 'ot-1' }, 201);
      },
    });
    await holdTwo();
    fireEvent.click(screen.getByRole('radio', { name: /Slow card/ }));
    const payBtn = screen.getByRole('button', { name: /^Pay \$293\.96/ });
    fireEvent.click(payBtn);
    fireEvent.click(payBtn);
    expect(await screen.findAllByText('Paying…')).not.toHaveLength(0);
    release();
    await waitFor(() => expect(router.state.location.pathname).toBe('/orders/o-1'), { timeout: 3000 });
    const pays = calls.filter((c) => c.url.endsWith('/checkout'));
    expect(pays).toHaveLength(1);
    expect(pays[0]!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(pays[0]!.body).toEqual({ seatIds: [at('103', 'D', 8).id, at('103', 'D', 9).id], paymentMethod: 'pm_card_visa_slow' });
    expect(loadOrderToken('o-1')).toBe('ot-1');
  });

  it('a heading focus that lands late never takes focus from the answer that arrived first', async () => {
    // Hold the frames back: the hold's own "focus the heading" frame now runs after the declined card's message.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => frames.push(f));
    setup({
      extra: (c) => (c.url.endsWith('/checkout') ? json({ error: { code: 'payment_declined', message: 'Your card was declined.' }, orderId: 'o', status: 'failed' }, 402) : undefined),
    });
    await holdTwo();
    fireEvent.click(screen.getByRole('radio', { name: /Declined card/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    const msg = await screen.findByText('Your card was declined. Your seats are still held. Choose another card.');
    await waitFor(() => expect(msg).toHaveFocus());
    act(() => frames.splice(0).forEach((f) => f(0)));
    expect(msg).toHaveFocus();
  });

  it('keeps the seats held after a declined card, and the next card is a new attempt', async () => {
    const { calls } = setup({
      extra: (c) => (c.url.endsWith('/checkout') ? json({ error: { code: 'payment_declined', message: 'Your card was declined.' }, orderId: 'o', status: 'failed' }, 402) : undefined),
    });
    await holdTwo();
    fireEvent.click(screen.getByRole('radio', { name: /Declined card/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    const msg = await screen.findByText('Your card was declined. Your seats are still held. Choose another card.');
    await waitFor(() => expect(msg).toHaveFocus());
    await waitFor(() => expect(document.querySelector('link[rel~="icon"]')?.getAttribute('href')).toBe('/flags/n.svg'));
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/checkout'))).toHaveLength(2));
    const [a, b] = calls.filter((c) => c.url.endsWith('/checkout'));
    expect(a!.headers['idempotency-key']).not.toBe(b!.headers['idempotency-key']);
  });

  it('retries with the same key after a lost connection, so nobody is charged twice', async () => {
    const { calls } = setup({ extra: (c) => (c.url.endsWith('/checkout') ? Promise.reject(new TypeError('offline')) : undefined) });
    await holdTwo();
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    expect(await screen.findByText('We lost the connection. Press Pay again: you won’t be charged twice.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    await waitFor(() => expect(calls.filter((c) => c.url.endsWith('/checkout'))).toHaveLength(2));
    const [a, b] = calls.filter((c) => c.url.endsWith('/checkout'));
    expect(a!.headers['idempotency-key']).toBe(b!.headers['idempotency-key']);
  });

  it('says a payment is still being processed', async () => {
    setup({ extra: (c) => (c.url.endsWith('/checkout') ? json({ error: { code: 'request_in_progress', message: 'x' } }, 409) : undefined) });
    await holdTwo();
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    expect(await screen.findByText('Your payment is still being processed. Hold on a moment, then press Pay again.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('link[rel~="icon"]')?.getAttribute('href')).toBe('/flags/d.svg'));
  });

  it('goes back to choosing when the hold ran out at the till', async () => {
    const s = setup({
      extra: (c) => {
        if (!c.url.endsWith('/checkout')) return undefined;
        s.state.cart = { seatIds: [], expiresAt: null, remaining: 8 };
        return json({ error: { code: 'hold_expired', message: 'Some of your seats are no longer held.' } }, 409);
      },
    });
    await holdTwo();
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    expect(await screen.findByText('Your hold ran out and those seats went back on sale. The map is up to date, so pick again.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Choose your seats' })).toBeInTheDocument();
  });

  it('says anything else went wrong on our side', async () => {
    setup({ extra: (c) => (c.url.endsWith('/checkout') ? json({ error: { code: 'error', message: 'boom' } }, 500) : undefined) });
    await holdTwo();
    fireEvent.click(screen.getByRole('button', { name: /^Pay / }));
    expect(await screen.findByText('Something went wrong on our side. Press Pay again: you won’t be charged twice.')).toBeInTheDocument();
  });

  it('starts at paying when seats are already held, and gives them back with an empty hold', async () => {
    const held = [at('202', 'A', 1).id];
    const { calls } = setup({ cart: { seatIds: held, expiresAt: Date.now() + 200_000, remaining: 8 } });
    expect(await screen.findByRole('heading', { name: 'Pay for your seats' })).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: 'Pick a test card' })).toBeInTheDocument();
    // A screen reader's click asks once more instead of asking for a hold.
    const give = screen.getByRole('button', { name: 'Hold to give the seats back' });
    fireEvent.click(give);
    fireEvent.click(screen.getByRole('button', { name: /^Press again to confirm/ }));
    expect(await screen.findByRole('heading', { name: 'Choose your seats' })).toBeInTheDocument();
    expect(calls.find((c) => c.method === 'PUT')!.body).toEqual({ seatIds: [] });
  });

  it('leaving gives the seats back and goes home', async () => {
    const { calls, router } = setup();
    await screen.findByRole('heading', { name: 'Choose your seats' });
    fireEvent.click(screen.getByRole('button', { name: 'Hold to leave' }));
    fireEvent.click(screen.getByRole('button', { name: /^Press again to confirm/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
    expect(calls.some((c) => c.url.endsWith('/queue/leave') && c.method === 'POST')).toBe(true);
  });

  it('shows the time-ran-out page when the pass ends', async () => {
    setup({ extra: (c) => (c.url.endsWith('/cart') && c.method === 'GET' ? json({ error: { code: 'auth_required', message: 'x' } }, 401) : undefined) });
    expect(await screen.findByRole('heading', { name: 'Your time to shop ran out' })).toBeInTheDocument();
    expect(screen.getByText('The seats you hadn’t paid for went back on sale.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Get back in line' })).toBeInTheDocument();
  });

  it('keeps the last picture and says so when the seat data stops coming', async () => {
    let fail = false;
    setup({ extra: (c) => (fail && c.url.endsWith('/availability') ? json({ error: { code: 'down', message: 'down' } }, 503) : undefined) });
    await pickFromList(seat103(8));
    fail = true;
    expect(await screen.findByText('We can’t see the latest seats. Trying again.', {}, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Hold this seat/ })).toBeDisabled();
    await waitFor(() => expect(document.querySelector('link[rel~="icon"]')?.getAttribute('href')).toBe('/flags/f.svg'));
  });

  it('finds two seats together from the empty panel', async () => {
    setup();
    fireEvent.click(await screen.findByRole('button', { name: '2 together' }));
    const list = await screen.findByRole('list', { name: 'Your seats' });
    expect(within(list).getAllByText('Floor A')).toHaveLength(2);
  });

  it('drops a picked seat that someone else takes first', async () => {
    let states = allOpen;
    setup({ extra: (c) => (c.url.endsWith('/availability') ? json({ states, available: 0, sold: 0, generatedAt: 0 }) : undefined) });
    await pickFromList(seat103(8), seat103(9));
    const i = catalog.indexOf(at('103', 'D', 9));
    states = allOpen.slice(0, i) + 's' + allOpen.slice(i + 1);
    expect(await screen.findByText('Someone else got Section 103, Row D, Seat 9 first. Your other seat is still picked.', {}, { timeout: 4000 })).toBeInTheDocument();
  });
});

describe('seat model', () => {
  it('prints the clock with minutes and seconds, never negative', () => {
    expect(clock(272_000)).toBe('04:32');
    expect(clock(-5)).toBe('00:00');
  });
  it('tells the five states apart', () => {
    expect(seatState('a', false, false)).toBe('available');
    expect(seatState('a', true, false)).toBe('selected');
    expect(seatState('h', false, true)).toBe('held');
    expect(seatState('h', false, false)).toBe('theirs');
    expect(seatState('s', true, true)).toBe('sold');
  });
  it('words the allowance from the real numbers', () => {
    expect(limitText(0, 8)).toMatch(/already bought 8 seats/);
    expect(limitText(1, 8)).toBe('You can take 1 more seat. 8 seats is the most one person can take.');
  });
  it('keeps the payment key only when the next press is the same attempt', () => {
    expect(payOutcome(new ApiError(0, 'network_error', 'x')).keepKey).toBe(true);
    expect(payOutcome(new ApiError(402, 'payment_declined', 'x')).keepKey).toBe(false);
    expect(payOutcome(new ApiError(409, 'request_in_progress', 'x'))).toMatchObject({ keepKey: true, flag: 'D' });
    expect(payOutcome(new ApiError(409, 'seats_unavailable', 'x'))).toMatchObject({ lost: true, keepKey: false });
    expect(payOutcome(new ApiError(401, 'auth_required', 'x'))).toMatchObject({ expired: true });
  });
});

