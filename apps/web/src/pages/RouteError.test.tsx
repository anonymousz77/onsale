import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteError } from './RouteError';
import { reportError } from '../lib/report';

vi.mock('../lib/report', () => ({ reportError: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

function Boom(): never {
  throw new Error('kaboom');
}
const crashAt = (path: string) =>
  render(<RouterProvider router={createMemoryRouter([{ path, element: <Boom />, errorElement: <RouteError /> }], { initialEntries: [path] })} />);

describe('RouteError', () => {
  it('flies J and offers a reload instead of a blank page, without showing internals', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crashAt('/ops');
    expect(await screen.findByRole('heading', { name: 'This page caught fire' })).toBeInTheDocument();
    expect(screen.getByText('Nothing you bought is lost. Reload and carry on where you were.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload the page' })).toBeInTheDocument();
    expect(screen.getByText(/Flag J means/)).toBeInTheDocument();
    expect(screen.queryByText('kaboom')).toBeNull();
  });

  it('on the seats or an order, says the seats and orders are safe on the server', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    crashAt('/seats');
    expect(await screen.findByRole('heading', { name: 'Something broke on this page' })).toBeInTheDocument();
    expect(screen.getByText('Your seats and orders are safe on the server. Reload to carry on.')).toBeInTheDocument();
  });

  it('reports the crash to error monitoring once, but not a plain 404', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.mocked(reportError).mockClear();
    crashAt('/');
    await screen.findByRole('heading', { name: 'This page caught fire' });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]![0]).toMatchObject({ message: 'kaboom' });

    vi.mocked(reportError).mockClear();
    const lost = createMemoryRouter([{ path: '/', element: <p>home</p>, errorElement: <RouteError /> }], { initialEntries: ['/nowhere'] });
    render(<RouterProvider router={lost} />);
    expect(await screen.findByRole('heading', { name: 'You’ve gone off the quay' })).toBeInTheDocument();
    expect(reportError).not.toHaveBeenCalled();
  });
});
