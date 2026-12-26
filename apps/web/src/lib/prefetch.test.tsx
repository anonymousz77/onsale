import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EVENT_SLUG, prefetchEvent, useEvent } from './hooks';

afterEach(() => vi.unstubAllGlobals());

function Name() {
  const { data } = useEvent();
  return <p>{data ? data.name : 'loading'}</p>;
}

describe('prefetchEvent', () => {
  it('asks for the event at start-up, and the page that reads it later gets that answer without asking again', async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify({ id: 'e1', slug: EVENT_SLUG, name: 'Midnight Signal — Live in Concert' }), { status: 200 }));
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    prefetchEvent(client);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain(`/events/${EVENT_SLUG}`);
    render(
      <QueryClientProvider client={client}>
        <Name />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Midnight Signal — Live in Concert')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
