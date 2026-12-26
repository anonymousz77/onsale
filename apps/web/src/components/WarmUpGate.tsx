import { useEffect, useState, type ReactNode } from 'react';
import { apiKnownUp, markApiUp, onApiUp, waitForApi } from '../lib/warmup';
import { StatePage } from './StatePage';

/** A quick answer never flashes the waking state. */
export const SHOW_AFTER_MS = 600;
const STILL_TRYING_AFTER_MS = 20_000;

/** Inside the arena, so the 3D loads while the free API host wakes up. It opens by itself: no button. */
export function WarmUpGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<'checking' | 'waking' | 'ready'>(() => (apiKnownUp() ? 'ready' : 'checking'));
  const [long, setLong] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    const show = setTimeout(() => setPhase((p) => (p === 'checking' ? 'waking' : p)), SHOW_AFTER_MS);
    const still = setTimeout(() => setLong(true), STILL_TRYING_AFTER_MS);
    // Whichever answers first opens the gate: any API call (the event, from the CDN, is usually first) or the check
    // below. It may already have answered since the first render (a preloaded event lands that fast): then this runs now.
    const off = onApiUp(() => {
      ctrl.abort();
      clearTimeout(show);
      clearTimeout(still);
      setPhase('ready');
    });
    if (ctrl.signal.aborted) return off;
    // Keep trying for as long as the page is open.
    void waitForApi({ signal: ctrl.signal, timeoutMs: Number.POSITIVE_INFINITY }).then((up) => {
      if (up && !ctrl.signal.aborted) markApiUp();
    });
    return () => {
      off();
      ctrl.abort();
      clearTimeout(show);
      clearTimeout(still);
    };
  }, []);

  if (phase === 'ready') return <>{children}</>;
  if (phase === 'checking') return <div className="warm-wait" aria-busy="true" />;
  return (
    <StatePage flag="Z" heading="The box office is waking up">
      <p>
        It dozes off when nobody’s around. This usually takes a few seconds, and it opens by itself.
        {long && ' Still trying. You can leave this open.'}
      </p>
    </StatePage>
  );
}
