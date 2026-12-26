import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserRouter, RouterProvider } from 'react-router';
import { CSPProvider } from '@base-ui/react/csp-provider';
// Only the files that are used: one weight of the display face, the variable body and mono.
import '@fontsource/dela-gothic-one/latin-400.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-mono/wght.css';
import './tokens.css';
import './base.css';
import './ui/ui.css';
import './app.css';
import { routes } from './routes';
import { loadMonitoring } from './lib/report';
import { whenSettled } from './lib/settled';
import { prefetchLater } from './lib/later';
import { prefetchEvent } from './lib/hooks';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});
prefetchEvent(queryClient);

const router = createBrowserRouter(routes);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <CSPProvider disableStyleElements>
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </CSPProvider>
  </StrictMode>,
);

// After the page heading has painted: an error before then loads it at once (see report.ts).
whenSettled(() => void loadMonitoring(), 4000);
// The queue and seats pages, into the cache without running them, so getting in line is instant.
whenSettled(prefetchLater, 6000);
