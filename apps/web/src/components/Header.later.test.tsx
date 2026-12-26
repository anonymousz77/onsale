import { act, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./HeaderMenus', () => ({
  FlagMenu: () => <p>real flag menu</p>,
  AccountMenu: () => <p>real account menu</p>,
  PhoneMenu: () => <p>real phone menu</p>,
}));

type Entry = { element?: { tagName: string } | null };
let observed: ((list: { getEntries: () => Entry[] }) => void) | null = null;
class FakeObserver {
  static supportedEntryTypes = ['largest-contentful-paint'];
  constructor(cb: (list: { getEntries: () => Entry[] }) => void) {
    observed = cb;
  }
  observe() {}
  disconnect() {}
}

afterEach(() => {
  observed = null;
  vi.unstubAllGlobals();
});

describe('Header menus', () => {
  it('load only after the page heading has painted, so their code never delays it', { timeout: 10_000 }, async () => {
    vi.stubGlobal('PerformanceObserver', FakeObserver);
    const { Header } = await import('./Header');
    render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <Header /> }])} />);
    // Longer than the old wait for the first idle moment (1.5 s where it can't be observed).
    await act(() => new Promise((r) => setTimeout(r, 1800)));
    expect(screen.queryByText('real flag menu')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Flag P: what it means/ })).toBeInTheDocument();
    act(() => observed?.({ getEntries: () => [{ element: { tagName: 'H1' } }] }));
    expect(await screen.findByText('real flag menu')).toBeInTheDocument();
  });
});
