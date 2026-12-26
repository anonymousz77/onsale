import { useLayoutEffect } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const holdingPage = () => new Response('<html>SERVICE WAKING UP</html>', { status: 200, headers: { 'content-type': 'text/html' } });

// Fresh module per test: the "API is up" flag is module-level by design.
async function load() {
  vi.resetModules();
  return (await import('./WarmUpGate')).WarmUpGate;
}

describe('WarmUpGate', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('renders the app straight away when the API is up, never flashing the waking state', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ ok: true })));
    const WarmUpGate = await load();
    render(<WarmUpGate><p>the app</p></WarmUpGate>);
    expect(await screen.findByText('the app')).toBeInTheDocument();
    expect(screen.queryByText('The box office is waking up')).not.toBeInTheDocument();
  });

  it('opens as soon as any real API answer arrives, without waiting for its own health check', async () => {
    // The event comes from the CDN in a fraction of the time an uncached /health takes; either proves the API is up.
    vi.stubGlobal('fetch', vi.fn((url: string) => (url.endsWith('/health') ? new Promise<Response>(() => {}) : Promise.resolve(json({ id: 'e1', name: 'Midnight Signal' })))));
    const WarmUpGate = await load();
    const { api } = await import('../lib/api');
    render(<WarmUpGate><p>the app</p></WarmUpGate>);
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
    await act(async () => { await api.event('midnight-signal-live'); });
    expect(screen.getByText('the app')).toBeInTheDocument();
    expect(screen.queryByText('The box office is waking up')).not.toBeInTheDocument();
  });

  it('opens when the answer lands between its first render and its effect, as a preloaded event can', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const WarmUpGate = await load();
    const { markApiUp } = await import('../lib/apiUp');
    // A layout effect runs after the gate's first render and before its own (passive) effect.
    function AnswerArrives() {
      useLayoutEffect(() => markApiUp(), []);
      return null;
    }
    render(<><WarmUpGate><p>the app</p></WarmUpGate><AnswerArrives /></>);
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('shows flag Z only after 600 ms while the host serves its holding page, then opens by itself', async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () => { throw new TypeError('CORS'); })
      .mockImplementationOnce(async () => holdingPage())
      .mockImplementation(async () => json({ ok: true, db: true, redis: true }));
    vi.stubGlobal('fetch', fetchMock);
    const WarmUpGate = await load();
    render(<WarmUpGate><p>the app</p></WarmUpGate>);
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(screen.queryByText('The box office is waking up')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(screen.getByRole('heading', { name: 'The box office is waking up' })).toBeInTheDocument();
    expect(screen.getByText(/Flag Z means “I require a tug”/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });

  it('after 20 seconds says it is still trying, and keeps trying for as long as the page is open', async () => {
    let up = false;
    vi.stubGlobal('fetch', vi.fn(async () => (up ? json({ ok: true }) : holdingPage())));
    const WarmUpGate = await load();
    render(<WarmUpGate><p>the app</p></WarmUpGate>);
    await act(() => vi.advanceTimersByTimeAsync(21_000));
    expect(screen.getByText(/Still trying. You can leave this open./)).toBeInTheDocument();
    await act(() => vi.advanceTimersByTimeAsync(180_000));
    expect(screen.queryByText('the app')).not.toBeInTheDocument();
    up = true;
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(await screen.findByText('the app')).toBeInTheDocument();
  });
});
