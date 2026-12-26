import { useEffect, useState, type ReactNode } from 'react';
import { apiKnownUp, markApiUp, waitForApi } from '../lib/warmup';
import { StatePage } from './StatePage';

/** A quick answer never flashes the waking state. */
export const SHOW_AFTER_MS = 600;
const STILL_TRYING_AFTER_MS = 20_000;

/** Inside the arena, so the 3D loads while the free API host wakes up. It opens by itself: no button. */
export function WarmUpGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<'checking' | 'waking' | 'ready'>(() => (apiKnownUp() ? 'ready' : 'checking'));
  const [long, setLong] = useState(false);

  useEffect(() => {
    if (apiKnownUp()) return;
    const ctrl = new AbortController();
    const show = setTimeout(() => setPhase((p) => (p === 'checking' ? 'waking' : p)), SHOW_AFTER_MS);
    const still = setTimeout(() => setLong(true), STILL_TRYING_AFTER_MS);
    // Keep trying for as long as the page is open.
    void waitForApi({ signal: ctrl.signal, timeoutMs: Number.POSITIVE_INFINITY }).then((up) => {
      if (!up || ctrl.signal.aborted) return;
      markApiUp();
      setPhase('ready');
    });
    return () => {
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
