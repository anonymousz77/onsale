import { Navigate, type RouteObject } from 'react-router';
import { RouteWait, Shell } from './components/Shell';
import { RouteError } from './pages/RouteError';
import { NotFound } from './pages/NotFound';

// Each route is its own chunk.
export const routes: RouteObject[] = [
  {
    element: <Shell />,
    // Inside the shell, so the header and footer stay when a screen crashes.
    children: [
      {
        errorElement: <RouteError />,
        // While the first page's chunk loads, the shell (header, arena, footer) still paints, with a quiet page under it.
        hydrateFallbackElement: <RouteWait />,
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
];
