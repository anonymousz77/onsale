import { useEffect } from 'react';
import { Outlet, ScrollRestoration, useLocation } from 'react-router';
import { WorldStage } from '../world/WorldStage';
import { HouseLights, useLights } from '../ui/lights';
import { Header } from './Header';
import { Footer } from './Footer';
import { WarmUpGate } from './WarmUpGate';

/** The picture shown in place of the arena when 3D can't run. */
export function stillFor(pathname: string): 'arena' | 'line' | 'door' {
  if (pathname === '/queue') return 'line';
  if (pathname === '/' || pathname === '/seats' || pathname === '/ops' || pathname === '/tickets' || pathname.startsWith('/orders/')) return 'arena';
  return 'door';
}

/** One canvas for the whole site, outside the router outlet, so the arena survives every navigation. */
export function Shell() {
  const lights = useLights();
  const { pathname } = useLocation();
  // The phone's status bar takes the header's colour: white with the house lights up, night blue with them down.
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const colour = getComputedStyle(document.documentElement).getPropertyValue(lights === 'down' ? '--night-2' : '--white').trim();
    if (meta && colour) meta.content = colour;
  }, [lights]);
  return (
    <WorldStage still={stillFor(pathname)} lights={lights}>
      <HouseLights />
      <a className="skip" href="#main">
        Skip to the page
      </a>
      <Header />
      <main className="page" id="main" tabIndex={-1}>
        <WarmUpGate>
          <Outlet />
        </WarmUpGate>
      </main>
      <Footer />
      <div className="sr" role="status" aria-live="polite" id="say" />
      {/* A new page opens at its top; Back returns to where the reader was. */}
      <ScrollRestoration />
    </WorldStage>
  );
}

/** The page area while the first page's code is still on its way: empty, the height of a page, and said once. */
export function RouteWait() {
  return (
    <div className="route-wait" aria-busy="true">
      <p className="sr" role="status">
        Loading the page…
      </p>
    </div>
  );
}
