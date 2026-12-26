import { useEffect, useState } from 'react';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import { api, type Stats } from './api';
import { EVENT_SLUG } from './slug';

export { EVENT_SLUG };

// Patient retries: a request can still race the tail end of a cold start.
const eventQuery = {
  queryKey: ['event', EVENT_SLUG],
  queryFn: () => api.event(EVENT_SLUG),
  staleTime: Infinity,
  retry: 4,
  retryDelay: (n: number) => Math.min(1000 * 2 ** n, 8000),
};

export function useEvent() {
  return useQuery(eventQuery);
}

/**
 * Asks for the event as the app starts, alongside the check that the API is awake, instead of after it: the first
 * heading on most pages is the act's name, and this takes one round trip off the way to it.
 */
export function prefetchEvent(client: QueryClient) {
  void client.prefetchQuery(eventQuery);
}

export function useStats(eventId: string | undefined, intervalMs: number | ((stats: Stats | undefined) => number) = 2000) {
  return useQuery({
    queryKey: ['stats', eventId],
    queryFn: () => api.stats(eventId!),
    enabled: !!eventId,
    refetchInterval: typeof intervalMs === 'number' ? intervalMs : (query) => intervalMs(query.state.data),
  });
}

type ActivityStats = { queue: Pick<Stats['queue'], 'waiting' | 'active'>; simulator: Pick<Stats['simulator'], 'activeBots'> };

/**
 * Live ops refreshes every second while there is something to watch, and every 5 s
 * otherwise. Each stats rebuild costs Redis commands, which the free tier counts.
 */
export function opsPollMs(stats: ActivityStats | undefined): number {
  if (!stats) return 5000;
  return stats.queue.waiting > 0 || stats.queue.active > 0 || stats.simulator.activeBots > 0 ? 1000 : 5000;
}

/** Re-renders every `ms` so countdowns stay live. */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

export function formatDate(iso: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(iso));
}
