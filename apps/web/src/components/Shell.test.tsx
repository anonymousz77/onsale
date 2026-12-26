import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Shell } from './Shell';
import { routes } from '../routes';
import { setLights } from '../ui/lights';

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

  it('colours the phone’s status bar like the header, with the house lights up or down', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true, db: true, redis: true }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const meta = document.head.appendChild(Object.assign(document.createElement('meta'), { name: 'theme-color', content: '#FFFFFF' }));
    document.documentElement.style.setProperty('--white', '#FFFFFF');
    document.documentElement.style.setProperty('--night-2', '#12255A');
    const router = createMemoryRouter([{ element: <Shell />, children: [{ path: '/', element: <h1>Home</h1> }] }]);
    render(<RouterProvider router={router} />);
    await screen.findByRole('heading', { name: 'Home' });
    act(() => setLights(false));
    expect(meta.content).toBe('#12255A');
    act(() => setLights(true));
    expect(meta.content).toBe('#FFFFFF');
    meta.remove();
  });

  it('paints the header while the first page’s code is still loading, with a quiet page under it', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    const router = createMemoryRouter(routes, { initialEntries: ['/door'] });
    render(<RouterProvider router={router} />);
    expect(screen.getByRole('banner')).toBeInTheDocument();
    expect(screen.getByText('Loading the page…')).toBeInTheDocument();
  });
});
