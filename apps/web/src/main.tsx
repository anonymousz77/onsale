import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router';
import { CSPProvider } from '@base-ui/react/csp-provider';
// Only the files that are used: one weight of the display face, the variable body and mono.
import '@fontsource/dela-gothic-one/latin-400.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css';
import './tokens.css';
import './base.css';
import './ui/ui.css';
import './app.css';
import { Shell } from './components/Shell';
import { RouteError } from './pages/RouteError';
import { NotFound } from './pages/NotFound';
import { loadMonitoring } from './lib/report';
import { prefetchEvent } from './lib/hooks';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});
prefetchEvent(queryClient);

// Each route is its own chunk.
const router = createBrowserRouter([
  {
    element: <Shell />,
    // Inside the shell, so the header and footer stay when a screen crashes.
    children: [
      {
        errorElement: <RouteError />,
        children: [
          { path: '/', lazy: () => import('./pages/LandingPage').then((m) => ({ Component: m.LandingPage })) },
          { path: '/queue', lazy: () => import('./pages/QueuePage').then((m) => ({ Component: m.QueuePage })) },
          { path: '/seats', lazy: () => import('./pages/SeatsPage').then((m) => ({ Component: m.SeatsPage })) },
          { path: '/orders/:orderId', lazy: () => import('./pages/OrderPage').then((m) => ({ Component: m.OrderPage })) },
          { path: '/ops', lazy: () => import('./pages/OpsPage').then((m) => ({ Component: m.OpsPage })) },
          { path: '/signin', lazy: () => import('./pages/AuthPages').then((m) => ({ Component: m.SignInPage })) },
          { path: '/signup', lazy: () => import('./pages/AuthPages').then((m) => ({ Component: m.SignUpPage })) },
          { path: '/tickets', lazy: () => import('./pages/MyTicketsPage').then((m) => ({ Component: m.MyTicketsPage })) },
          { path: '/door', lazy: () => import('./pages/DoorPage').then((m) => ({ Component: m.DoorPage })) },
          { path: '/me', element: <Navigate to="/tickets" replace /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </CSPProvider>
  </StrictMode>,
);

const idle = (f: () => void) => ('requestIdleCallback' in window ? requestIdleCallback(f, { timeout: 4000 }) : setTimeout(f, 2000));
idle(() => void loadMonitoring());
