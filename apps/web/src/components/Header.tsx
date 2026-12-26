import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Flag } from '../ui/Flag';
import { SquashSwitch } from '../ui/SquashSwitch';
import { setLights, useLights } from '../ui/lights';
import { useFlying } from '../lib/signal';
import { Icon } from './Icon';

export const REPO_URL = 'https://github.com/anonymousz77/onsale';

// The menus are their own chunk (section 14: the first page draws without them).
const loadMenus = () => import('./HeaderMenus');
const FlagMenu = lazy(() => loadMenus().then((m) => ({ default: m.FlagMenu })));
const AccountMenu = lazy(() => loadMenus().then((m) => ({ default: m.AccountMenu })));
const PhoneMenu = lazy(() => loadMenus().then((m) => ({ default: m.PhoneMenu })));

/** True once the browser is idle after the first paint: then the real menus may load. */
function useIdle() {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    const go = () => setIdle(true);
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(go, { timeout: 3000 });
      return () => cancelIdleCallback(id);
    }
    const id = setTimeout(go, 1500);
    return () => clearTimeout(id);
  }, []);
  return idle;
}

/**
 * Shows `stand` (a button that looks exactly like the real trigger) until the menus are wanted: when the browser is
 * idle, or at once on the first press, in which case the real menu opens as soon as it arrives.
 */
function Later({ idle, stand, real }: { idle: boolean; stand: (press: () => void) => ReactNode; real: (open: boolean) => ReactNode }) {
  const [pressed, setPressed] = useState(false);
  const fallback = stand(() => setPressed(true));
  if (!idle && !pressed) return fallback;
  return <Suspense fallback={fallback}>{real(pressed)}</Suspense>;
}

/** A white strip with a ring at each end, like the canvas heading a flag is sewn to. */
export function Header() {
  const flag = useFlying();
  const lights = useLights();
  const idle = useIdle();
  return (
    <header className="hd">
      <Later
        idle={idle}
        stand={(press) => (
          <button type="button" className="hd-flag" aria-label={`Flag ${flag}: what it means`} aria-haspopup="dialog" onClick={press}>
            <span className="hoist hd-hoist">
              <Flag code={flag} />
            </span>
          </button>
        )}
        real={(open) => <FlagMenu flag={flag} open={open} />}
      />
      <Link to="/" className="hd-word">
        onsale
      </Link>
      <nav className="hd-nav" aria-label="Main">
        <Link to="/ops">Live ops</Link>
        <a href={REPO_URL}>Source code</a>
        <Later
          idle={idle}
          stand={(press) => (
            <button type="button" className="om-trigger hd-account" aria-haspopup="menu" onClick={press}>
              My tickets
              <Icon name="chevron" />
            </button>
          )}
          real={(open) => <AccountMenu open={open} />}
        />
        <SquashSwitch label="House lights" checked={lights === 'up'} onChange={setLights} />
      </nav>
      <Later
        idle={idle}
        stand={(press) => (
          <button type="button" className="om-trigger hd-menu" aria-haspopup="menu" onClick={press}>
            Menu
          </button>
        )}
        real={(open) => <PhoneMenu open={open} />}
      />
    </header>
  );
}
