import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueuePage } from './QueuePage';

vi.mock('./SeatsPage', () => ({ SeatsPage: () => null }));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-20T19:00:00.000Z',
  onsaleAt: '2026-12-20T19:00:00.000Z',
  layout: [],
  rules: { holdSeconds: 300, passSeconds: 300, maxSeats: 8, admitPerSecond: 25 },
};
const stats = {
  queue: { waiting: 180, active: 10, joined: 400, admitted: 200, abandoned: 3, admitRatePerSec: 25, maxActive: 50 },
  sales: { paidOrders: 1, failedOrders: 0, pendingOrders: 0, revenueCents: 0, ticketsSold: 404, oversold: 0, capacity: 696, held: 0 },
  simulator: { activeBots: 0, runTotal: 0, nextRunAt: null, enabled: true, maxBots: 300 },
  generatedAt: 0,
};
const waiting = (position: number) => ({ state: 'waiting', position, ahead: position - 1, etaSeconds: 2, queueSize: 180, letInPerSec: 25 });
const auth = { user: { id: 'u1', email: null, guest: true, role: 'user' }, userAccessToken: 'user-token', accessExpiresAt: Date.now() + 3_600_000, refreshToken: 'r1' };

type Answer = unknown | (() => unknown);
/** `status` answers each poll in turn; the last one repeats. An Error means the network failed. */
function mockApi({ join, status = [] }: { join?: Answer; status?: Answer[] }) {
  let polls = 0;
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url, init) => {
    const u = String(url);
    const pick = (a: Answer) => {
      const v = typeof a === 'function' ? (a as () => unknown)() : a;
      if (v instanceof Error) throw v;
      const { __status, ...body } = v as { __status?: number };
      return json(body, __status ?? 200);
    };
    if (u.endsWith('/queue/status')) return pick(status[Math.min(polls++, status.length - 1)]);
    if (u.endsWith('/queue') && init?.method === 'POST') return pick(join ?? { queueToken: 'q-joined', ...waiting(38) });
    if (u.endsWith('/stats')) return json(stats);
    if (u.endsWith('/seats')) return json({ seats: [] });
    if (u.endsWith('/availability')) return json({ states: '', available: 0, sold: 0, generatedAt: 0 });
    if (u.endsWith('/auth/guest')) return json(auth);
    if (u.includes('/events/midnight-signal-live')) return json(event);
    return json({ error: { code: 'not_found', message: 'no' } }, 404);
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

function Landing() {
  const { state } = useLocation() as { state: { left?: boolean } | null };
  return <p>Landing{state?.left ? ': you left' : ''}</p>;
}

function show() {
  const router = createMemoryRouter(
    [
      { path: '/queue', element: <QueuePage /> },
      { path: '/', element: <Landing /> },
      { path: '/seats', element: <p>Seats page</p> },
      { path: '/ops', element: <p>Live ops page</p> },
    ],
    { initialEntries: ['/queue'] },
  );
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const calls = (fn: ReturnType<typeof mockApi>, end: string, method = 'GET') =>
  fn.mock.calls.filter(([u, i]) => String(u).endsWith(end) && (i?.method ?? 'GET') === method);

describe('QueuePage', { timeout: 20_000 }, () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    localStorage.setItem('onsale.auth', JSON.stringify(auth));
  });
  afterEach(() => vi.unstubAllGlobals());

  it('joins with the user token when this tab has no place, and shows the place with the real facts', async () => {
    const fn = mockApi({ status: [waiting(38)] });
    show();
    expect(await screen.findByRole('heading', { name: '38 in line' }, { timeout: 10_000 })).toBeInTheDocument();
    const [join] = calls(fn, '/queue', 'POST');
    expect((join![1]!.headers as Record<string, string>).authorization).toBe('Bearer user-token');
    expect(JSON.parse(sessionStorage.getItem('onsale.session')!)).toMatchObject({ eventId: 'e1', queueToken: 'q-joined' });
    expect(screen.getByText('About 2 seconds')).toBeInTheDocument();
    expect(screen.getByText('25 a second')).toBeInTheDocument();
    expect(await screen.findByText('292 seats left')).toBeInTheDocument();
    expect(screen.getByText(/your place is the same in every tab/)).toBeInTheDocument();
    expect(screen.getByText(/Then you have 5 minutes to choose seats/)).toBeInTheDocument();
    await waitFor(() => expect(document.title).toBe('38 in line · onsale'));
  });

  it('without 3D, the flat cloth lands at its first height instead of rising from nothing, and moves after that', async () => {
    mockApi({ status: [waiting(38)] });
    const seen: { move: string; still: boolean }[] = [];
    const watch = new MutationObserver(() => {
      const c = document.querySelector<HTMLElement>('.cloth-flat');
      if (c) seen.push({ move: c.style.transform, still: c.hasAttribute('data-still') });
    });
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'data-still'] });
    show();
    await screen.findByRole('heading', { name: '38 in line' }, { timeout: 10_000 });
    await waitFor(() => expect(document.querySelector('.cloth-flat')).not.toHaveAttribute('data-still'));
    watch.disconnect();
    const first = seen.find((s) => s.move !== '');
    expect(first).toMatchObject({ still: true });
  });

  it('moves the flat cloth with a transform, never its height: a changing height shifts the layout on every frame', async () => {
    mockApi({ status: [waiting(38)] });
    show();
    await screen.findByRole('heading', { name: '38 in line' }, { timeout: 10_000 });
    const cloth = document.querySelector<HTMLElement>('.cloth-flat')!;
    expect(cloth.style.height).toBe('');
    // Its white top edge (14px) stays in view even at the bottom, as before.
    expect(cloth.style.transform).toMatch(/^translateY\(min\(\d+(\.\d+)?%, calc\(100% - 14px\)\)\)$/);
  });

  it('keeps one place per person: a tab with a saved queue token polls it instead of joining', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-saved' }));
    const fn = mockApi({ status: [waiting(12), waiting(9)] });
    show();
    expect(await screen.findByRole('heading', { name: '12 in line' })).toBeInTheDocument();
    expect(calls(fn, '/queue', 'POST')).toHaveLength(0);
    const [poll] = calls(fn, '/queue/status');
    expect((poll![1]!.headers as Record<string, string>).authorization).toBe('Bearer q-saved');
    expect(await screen.findByRole('heading', { name: '9 in line' }, { timeout: 10_000 })).toBeInTheDocument();
  });

  it('joins again with the user token when the saved queue token is refused, keeping the same place', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-old' }));
    const fn = mockApi({ status: [{ __status: 401, error: { code: 'invalid_queue_token', message: 'no' } }, waiting(38)] });
    show();
    expect(await screen.findByRole('heading', { name: '38 in line' })).toBeInTheDocument();
    expect(calls(fn, '/queue', 'POST')).toHaveLength(1);
  });

  it('when admitted, saves the access pass and takes you to the seats', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-saved' }));
    mockApi({ status: [waiting(2), { state: 'admitted', expiresAt: 123, accessToken: 'pass-1' }] });
    show();
    expect(await screen.findByRole('heading', { name: '2 in line' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'It’s your turn' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(JSON.parse(sessionStorage.getItem('onsale.session')!)).toMatchObject({ accessToken: 'pass-1', accessExpiresAt: 123 });
    await waitFor(() => expect(document.title).toBe('It’s your turn · onsale'));
    expect(await screen.findByText('Seats page', undefined, { timeout: 10_000 })).toBeInTheDocument();
  });

  it('when joining lets you straight in, fetches the pass before going to the seats', async () => {
    const fn = mockApi({ join: { queueToken: 'q-1', state: 'admitted', expiresAt: 9 }, status: [{ state: 'admitted', expiresAt: 99, accessToken: 'pass-3' }] });
    show();
    expect(await screen.findByText('No line right now.', undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(calls(fn, '/queue/status')).toHaveLength(1);
    expect(JSON.parse(sessionStorage.getItem('onsale.session')!)).toMatchObject({ queueToken: 'q-1', accessToken: 'pass-3' });
  });

  it('with no line at all, says so and never shows a number', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-saved' }));
    mockApi({ status: [{ state: 'admitted', expiresAt: 123, accessToken: 'pass-2' }] });
    show();
    expect(await screen.findByText('No line right now.')).toBeInTheDocument();
    expect(screen.queryByText(/in line$/)).not.toBeInTheDocument();
    expect(await screen.findByText('Seats page', undefined, { timeout: 10_000 })).toBeInTheDocument();
  });

  it('shows sold out with flag N and both ways on', async () => {
    mockApi({ status: [{ state: 'sold_out' }] });
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-saved' }));
    show();
    expect(await screen.findByRole('heading', { name: 'Every seat has been sold' })).toBeInTheDocument();
    expect(screen.getByText('Thanks for waiting.')).toBeInTheDocument();
    expect(screen.getByText('Flag N means “no”')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'See how it sold' }));
    expect(await screen.findByText('Live ops page')).toBeInTheDocument();
  });

  it('shows an expired place with flag Y, and “Get back in line” joins again', async () => {
    const fn = mockApi({ join: { queueToken: 'q-1', state: 'unknown' } });
    show();
    expect(await screen.findByRole('heading', { name: 'Your place has expired' })).toBeInTheDocument();
    expect(screen.getByText('Flag Y means “I am dragging my anchor”')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Get back in line' }));
    await waitFor(() => expect(calls(fn, '/queue', 'POST')).toHaveLength(2));
  });

  it('keeps the place when the connection drops and counts down from the last answer', async () => {
    sessionStorage.setItem('onsale.session', JSON.stringify({ eventId: 'e1', queueToken: 'q-saved' }));
    mockApi({ status: [waiting(38), new TypeError('offline')] });
    show();
    expect(await screen.findByRole('heading', { name: '38 in line' })).toBeInTheDocument();
    expect(await screen.findByText(/^Connection lost\. Retrying\. Your place is kept for (20|1?[0-9]) seconds?\.$/, undefined, { timeout: 10_000 })).toBeInTheDocument();
    // The number is the last one heard, and says so: in words, and drawn in outline instead of solid.
    expect(screen.getByRole('heading', { name: '38 in line when we last heard' })).toBeInTheDocument();
    expect(document.querySelector('.qu-place')).toHaveAttribute('data-stale');
    await waitFor(() => expect(document.title).toBe('Connection lost · onsale'));
    expect(screen.queryByText('About 2 seconds')).not.toBeInTheDocument();
  });

  it('“Hold to leave the line” forgets the place and goes back to the landing page', async () => {
    mockApi({ status: [waiting(38)] });
    show();
    await screen.findByRole('heading', { name: '38 in line' });
    const leave = screen.getByRole('button', { name: 'Hold to leave the line' });
    fireEvent.click(leave); // a screen reader's bare click asks once more
    expect(leave).toHaveTextContent('Press again to confirm');
    fireEvent.click(leave);
    expect(await screen.findByText('Landing: you left')).toBeInTheDocument();
    expect(sessionStorage.getItem('onsale.session')).toBeNull();
  });

  it('“Ring when it’s my turn” turns the sound on', async () => {
    vi.stubGlobal('AudioContext', class { resume = () => Promise.resolve(); suspend = () => Promise.resolve(); });
    mockApi({ status: [waiting(38)] });
    show();
    const ring = await screen.findByRole('switch', { name: 'Ring when it’s my turn' });
    expect(ring).not.toBeChecked();
    await act(async () => fireEvent.click(ring));
    expect(ring).toBeChecked();
    expect(localStorage.getItem('onsale.sound')).toBe('on');
    await act(async () => fireEvent.click(ring));
    expect(localStorage.getItem('onsale.sound')).toBeNull();
  });
});
