import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Entry = { element?: { tagName: string } | null };
let observed: ((list: { getEntries: () => Entry[] }) => void) | null;

/** A browser that reports largest-contentful-paint entries when the test says so. */
function paintsObservable() {
  class FakeObserver {
    static supportedEntryTypes = ['largest-contentful-paint'];
    constructor(cb: (list: { getEntries: () => Entry[] }) => void) {
      observed = cb;
    }
    observe() {}
    disconnect() {
      observed = null;
    }
  }
  vi.stubGlobal('PerformanceObserver', FakeObserver);
}
const paint = (tagName: string) => observed?.({ getEntries: () => [{ element: { tagName } }] });

beforeEach(() => {
  vi.useFakeTimers();
  observed = null;
  // The idle moment comes at once here: what is under test is the wait for the heading.
  vi.stubGlobal('requestIdleCallback', (f: () => void) => setTimeout(f, 0));
  vi.stubGlobal('cancelIdleCallback', (id: number) => clearTimeout(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('whenSettled', () => {
  it('waits for the page heading to paint before running, then runs at the next idle moment', async () => {
    paintsObservable();
    const { whenSettled } = await import('./settled');
    const f = vi.fn();
    whenSettled(f);
    await vi.advanceTimersByTimeAsync(500);
    expect(f).not.toHaveBeenCalled();
    paint('H1');
    await vi.advanceTimersByTimeAsync(0);
    expect(f).toHaveBeenCalledOnce();
  });

  it('keeps waiting while only other elements paint', async () => {
    paintsObservable();
    const { whenSettled } = await import('./settled');
    const f = vi.fn();
    whenSettled(f);
    paint('P');
    paint('HEADER');
    await vi.advanceTimersByTimeAsync(1000);
    expect(f).not.toHaveBeenCalled();
  });

  it('gives up waiting after three seconds, for a page with no heading', async () => {
    paintsObservable();
    const { whenSettled } = await import('./settled');
    const f = vi.fn();
    whenSettled(f);
    await vi.advanceTimersByTimeAsync(2999);
    expect(f).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(50); // the limit, then the idle moment
    expect(f).toHaveBeenCalledOnce();
  });

  it('runs at the first idle moment where paints cannot be observed', async () => {
    const { whenSettled } = await import('./settled');
    const f = vi.fn();
    whenSettled(f);
    await vi.advanceTimersByTimeAsync(0);
    expect(f).toHaveBeenCalledOnce();
  });

  it('never runs once cancelled', async () => {
    paintsObservable();
    const { whenSettled } = await import('./settled');
    const f = vi.fn();
    const cancel = whenSettled(f);
    cancel();
    paint('H1');
    await vi.advanceTimersByTimeAsync(5000);
    expect(f).not.toHaveBeenCalled();
  });
});
