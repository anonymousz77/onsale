import { fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell } from './Shell';

afterEach(() => vi.unstubAllGlobals());

describe('Shell', () => {
  it('opens each new page at its top, not at the scroll of the page before', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, db: true, redis: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const scrollTo = vi.fn();
    vi.stubGlobal('scrollTo', scrollTo);
    const router = createMemoryRouter([
      {
        element: <Shell />,
        children: [
          { path: '/', element: <Link to="/queue">Get in line</Link> },
          { path: '/queue', element: <h1>In line</h1> },
        ],
      },
    ]);
    render(<RouterProvider router={router} />);
    fireEvent.click(await screen.findByRole('link', { name: 'Get in line' }));
    expect(await screen.findByRole('heading', { name: 'In line' })).toBeInTheDocument();
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });
});
