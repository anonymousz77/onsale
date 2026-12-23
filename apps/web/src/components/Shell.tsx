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
