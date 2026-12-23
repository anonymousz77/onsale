import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RouteError } from './RouteError';

afterEach(() => vi.restoreAllMocks());

function Boom(): never {
  throw new Error('kaboom');
}

describe('RouteError', () => {
  it('shows a way back instead of a blank page when a screen crashes', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // React logs the caught error
    const router = createMemoryRouter([{ path: '/', element: <Boom />, errorElement: <RouteError /> }]);
    render(<RouterProvider router={router} />);
    expect(await screen.findByRole('heading', { name: 'Something went wrong' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to the event' }).getAttribute('href')).toBe('/');
    expect(screen.queryByText('kaboom')).toBeNull(); // no internals shown to buyers
  });
});
