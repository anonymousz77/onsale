import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DoorPage } from './DoorPage';
import { clock } from './door/answer';
import { formatDate } from '../lib/hooks';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const refuse = (status: number, code: string, extra: Record<string, unknown> = {}) => json({ error: { code, message: 'refused', ...extra } }, status);

const event = {
  id: 'e1',
  slug: 'midnight-signal-live',
  name: 'Midnight Signal — Live in Concert',
  venue: 'Harbourfront Arena',
  startsAt: '2027-01-20T19:00:00.000Z',
  onsaleAt: '2026-12-20T19:00:00.000Z',
  layout: [
    { id: 'FL-A', name: 'Floor A', tier: 'floor', priceCents: 18900, rows: 6, seatsPerRow: 12, x: 0, y: 0, rotate: 0 },
    { id: '103', name: 'Section 103', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 14, x: 0, y: 0, rotate: 0 },
  ],
  rules: { holdSeconds: 300, passSeconds: 600, maxSeats: 8, admitPerSecond: 25 },
};
/** A code shaped like the real ones: base64url(JSON payload) + "." + signature. */
const codeFor = (seatId: string) => `${btoa(JSON.stringify({ v: 1, t: 't1', o: 'o1', s: seatId, e: 'e1' })).replace(/=+$/, '')}.c2lnbmF0dXJl`;
const CODE = codeFor('s8');

function mockApi(verify: () => Response | Promise<Response>) {
  const fn = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
    const u = String(url);
    if (u.endsWith('/tickets/verify')) return verify();
    if (u.endsWith('/events/e1/seats')) return json({ seats: [{ id: 's8', section: '103', row: '4', number: 8, priceCents: 12900 }] });
    if (u.includes('/orders/o9')) {
      return json({
        orderId: 'o9', eventId: 'e1', status: 'paid', subtotalCents: 0, feesCents: 0, totalCents: 0, failureReason: null, createdAt: '2026-12-23T10:00:00.000Z',
        paymentMethod: 'pm_card_visa', ticketsPending: false, ticketsFailed: false,
        seats: [{ id: 'sa', section: 'FL-A', row: 'C', number: 3 }, { id: 'sb', section: 'FL-A', row: 'C', number: 2 }],
        tickets: [{ seatId: 'sa', code: 'mine.code-for-floor-a' }, { seatId: 'sb', code: 'mine.code-for-floor-a-2' }],
      });
    }
    if (u.includes('/events/midnight-signal-live')) return json(event);
    return refuse(404, 'not_found');
  });
  vi.stubGlobal('fetch', fn);
  return fn;
}

function show(path = '/door') {
  const router = createMemoryRouter([{ path: '/door', element: <DoorPage /> }, { path: '/', element: <p>Landing</p> }], { initialEntries: [path] });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function paste(code: string) {
  const field = await screen.findByLabelText('Or paste a code', undefined, { timeout: 10_000 });
  fireEvent.change(field, { target: { value: code } });
  const check = screen.getByRole('button', { name: 'Check it' });
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
}

const verifyBody = (fn: ReturnType<typeof mockApi>) => JSON.parse(String(fn.mock.calls.find(([u]) => String(u).endsWith('/tickets/verify'))![1]!.body));

describe('DoorPage', { timeout: 20_000 }, () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.unstubAllGlobals();
    delete document.documentElement.dataset.door;
  });

  it('waits with the scanner, my tickets and a field to paste a code', async () => {
    mockApi(() => json({}));
    show();
    expect(await screen.findByRole('heading', { name: 'Scan a ticket' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start the camera' })).toBeInTheDocument();
    expect(await screen.findByText(/No tickets in this browser yet/, undefined, { timeout: 10_000 })).toBeInTheDocument();
    expect(document.documentElement.dataset.door).toBe('wait');
    await waitFor(() => expect(document.title).toBe('The door · onsale'));
  });

  it('lets a valid ticket in: flag C, green, the seat and the first scan time', async () => {
    const at = '2026-12-23T19:42:07.000Z';
    const fn = mockApi(() => json({ valid: true, ticketId: 't1', orderId: 'o1', seat: { id: 's8', section: '103', row: '4', number: 8 }, scannedAt: at }));
    show();
    await paste(`  ${CODE}  `);
    expect(await screen.findByRole('heading', { name: 'Come on in' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(verifyBody(fn)).toEqual({ code: CODE, eventId: 'e1' });
    expect(screen.getByText('Section 103, Row 4, Seat 8')).toBeInTheDocument();
    expect(screen.getByText(`First scan, ${clock(at)}`)).toBeInTheDocument();
    expect(screen.getByText('Flag C means “yes”')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.door).toBe('yes'));
    await waitFor(() => expect(document.title).toBe('Come on in · onsale'));
  });

  it('refuses a second scan: flag N, red, the seat and when it was let in', async () => {
    const first = new Date(Date.now() - 3 * 60_000 - 5_000).toISOString();
    mockApi(() => refuse(409, 'already_used', { firstScannedAt: first }));
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'Already scanned' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('Section 103, Row 4, Seat 8')).toBeInTheDocument();
    expect(screen.getByText(`Let in at ${clock(first)}, three minutes ago`)).toBeInTheDocument();
    expect(screen.getByText('Flag N means “no”')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.door).toBe('no'));
  });

  it('names the night a wrong-night ticket is for', async () => {
    mockApi(() => refuse(409, 'wrong_event', { ticketEvent: { name: 'Midnight Signal — Live in Concert', startsAt: '2026-11-21T19:30:00.000Z' } }));
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'Wrong night' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('This ticket is for Midnight Signal — Live in Concert')).toBeInTheDocument();
    expect(screen.getByText(`on ${formatDate('2026-11-21T19:30:00.000Z')}.`)).toBeInTheDocument();
  });

  it('says so when the wrong night has left the demo', async () => {
    mockApi(() => refuse(409, 'wrong_event'));
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'Wrong night' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('This ticket is for another night, and that night has left the demo.')).toBeInTheDocument();
  });

  it('refuses a forged code', async () => {
    mockApi(() => refuse(400, 'invalid_ticket'));
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'Not one of ours' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('The signature on this code isn’t ours, so the gate stays shut.')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.door).toBe('no'));
  });

  it('refuses a ticket whose order went with a demo reset', async () => {
    mockApi(() => refuse(404, 'ticket_not_found'));
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'That ticket is gone' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText(/old tickets go with it/)).toBeInTheDocument();
  });

  it('says the gate could not check when the connection fails: flag F, sky', async () => {
    mockApi(() => {
      throw new TypeError('offline');
    });
    show();
    await paste(CODE);
    expect(await screen.findByRole('heading', { name: 'The gate can’t check that right now' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByText('Look at your connection, then scan it again.')).toBeInTheDocument();
    expect(screen.getByText('Flag F means “I am disabled; communicate with me”')).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dataset.door).toBe('sky'));
  });

  it('checks one of this browser’s own tickets', async () => {
    localStorage.setItem('onsale.orders', JSON.stringify([{ orderId: 'o9', token: 'tok' }]));
    const fn = mockApi(() => refuse(409, 'already_used', { firstScannedAt: new Date().toISOString() }));
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'Floor A, Row C, Seat 3' }, { timeout: 10_000 }));
    expect(await screen.findByRole('heading', { name: 'Already scanned' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(verifyBody(fn).code).toBe('mine.code-for-floor-a');
    expect(screen.getByText('Floor A, Row C, Seat 3')).toBeInTheDocument();
  });

  it('lists this browser’s own tickets in seat order', async () => {
    localStorage.setItem('onsale.orders', JSON.stringify([{ orderId: 'o9', token: 'tok' }]));
    mockApi(() => refuse(404, 'not_found'));
    show();
    await screen.findByRole('button', { name: 'Floor A, Row C, Seat 3' }, { timeout: 10_000 });
    const names = screen.getAllByRole('button', { name: /^Floor A, Row C, Seat / }).map((b) => b.textContent);
    expect(names).toEqual(['Floor A, Row C, Seat 2', 'Floor A, Row C, Seat 3']);
  });

  it('offers the other ways in when there is no camera', async () => {
    mockApi(() => json({}));
    show();
    const start = await screen.findByRole('button', { name: 'Start the camera' }, { timeout: 10_000 });
    await waitFor(() => expect(start).toBeEnabled());
    fireEvent.click(start);
    expect(await screen.findByRole('alert', undefined, { timeout: 10_000 })).toHaveTextContent('No camera. Paste a code instead, or use one of your tickets.');
    // With no camera, the yellow button no longer points at it: a plain one offers another try.
    expect(screen.queryByRole('button', { name: 'Start the camera' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Try the camera again' })).not.toHaveClass('fb');
  });

  it('“Scan the next ticket” goes back to the scanner with an empty field', async () => {
    mockApi(() => refuse(400, 'invalid_ticket'));
    show(`/door?code=${CODE}`);
    expect(await screen.findByLabelText('Or paste a code', undefined, { timeout: 10_000 })).toHaveValue(CODE);
    fireEvent.click(await screen.findByRole('button', { name: 'Check it' }, { timeout: 10_000 }));
    fireEvent.click(await screen.findByRole('button', { name: 'Scan the next ticket' }, { timeout: 10_000 }));
    expect(await screen.findByRole('heading', { name: 'Scan a ticket' }, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getByLabelText('Or paste a code')).toHaveValue('');
    expect(document.documentElement.dataset.door).toBe('wait');
  });
});
