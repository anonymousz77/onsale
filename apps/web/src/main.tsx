import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { Layout } from './components/Layout';
import { EventPage } from './pages/EventPage';
import { QueuePage } from './pages/QueuePage';
import { SeatsPage } from './pages/SeatsPage';
import { OrderPage } from './pages/OrderPage';
import { OpsPage } from './pages/OpsPage';
import { SignInPage, SignUpPage } from './pages/AuthPages';
import { MyTicketsPage } from './pages/MyTicketsPage';
import { NotFound } from './pages/NotFound';
import { RouteError } from './pages/RouteError';
// Self-hosted fonts: no third-party requests, no layout shift from a slow font CDN.
import '@fontsource/big-shoulders-display/800';
import '@fontsource/big-shoulders-display/900';
import '@fontsource/atkinson-hyperlegible/400';
import '@fontsource/atkinson-hyperlegible/700';
import './styles.css';
import { initMonitoring } from './lib/monitoring';

initMonitoring();

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});

const router = createBrowserRouter([
  {
    element: <Layout />,
    // Inside the layout, so the header and footer stay when a screen crashes.
    children: [
      {
        errorElement: <RouteError />,
        children: [
          { path: '/', element: <EventPage /> },
          { path: '/queue', element: <QueuePage /> },
          { path: '/seats', element: <SeatsPage /> },
          { path: '/orders/:orderId', element: <OrderPage /> },
          { path: '/ops', element: <OpsPage /> },
          { path: '/signin', element: <SignInPage /> },
          { path: '/signup', element: <SignUpPage /> },
          { path: '/me', element: <MyTicketsPage /> },
          { path: '*', element: <NotFound /> },
        ],
      },
    ],
  },
]);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
