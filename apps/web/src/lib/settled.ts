/**
 * Work the first screen doesn't need (error monitoring, the real header menus, the next pages, the 3D) waits for the
 * page's heading. The first idle moment alone comes too early: it arrives while the event is still on its way, and a
 * chunk parsed then holds back the frame that paints the act's name (on a mid-range phone monitoring alone takes over a
 * second of processor time).
 */

/** Resolves once a page heading (h1) has been painted, or after `cap` ms, or at once where paints can't be observed. */
export function headingPainted(cap = 3000): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof PerformanceObserver === 'undefined' || !PerformanceObserver.supportedEntryTypes?.includes('largest-contentful-paint')) return resolve();
    const done = () => {
      po.disconnect();
      clearTimeout(t);
      resolve();
    };
    const po = new PerformanceObserver((list) => {
      if (list.getEntries().some((e) => (e as PerformanceEntry & { element?: Element | null }).element?.tagName === 'H1')) done();
    });
    const t = setTimeout(done, cap);
    po.observe({ type: 'largest-contentful-paint', buffered: true });
  });
}

/** Runs `f` at the first idle moment after the page heading has painted. Returns a function that cancels it. */
export function whenSettled(f: () => void, idleTimeout = 2000): () => void {
  let cancelled = false, idle = 0, timer: ReturnType<typeof setTimeout> | undefined;
  void headingPainted().then(() => {
    if (cancelled) return;
    if ('requestIdleCallback' in window) idle = requestIdleCallback(() => !cancelled && f(), { timeout: idleTimeout });
    else timer = globalThis.setTimeout(() => !cancelled && f(), 200);
  });
  return () => {
    cancelled = true;
    if (idle) cancelIdleCallback(idle);
    clearTimeout(timer);
  };
}
