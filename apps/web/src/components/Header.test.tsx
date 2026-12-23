import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Header } from './Header';
import { loadAuth } from '../lib/auth';

const USER = '6f0d1f6e-0000-4000-8000-000000000001';
const session = (guest: boolean) => ({
  user: { id: USER, email: guest ? null : 'sam@example.com', guest, role: 'user' },
  userAccessToken: 'access-1',
  accessExpiresAt: Date.now() + 15 * 60_000,
  refreshToken: 'refresh-1',
});
// The menus are their own chunk, loaded on the first press: the first test pays for importing it while the whole suite runs.
const LOAD = { timeout: 8000 };
const renderHeader = () => render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <Header /> }])} />);

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe('Header', () => {
  it('names the page’s flag and opens all eighteen from its menu', { timeout: 15_000 }, async () => {
    renderHeader();
    fireEvent.click(screen.getByRole('button', { name: /Flag P: what it means/ }));
    expect(await screen.findByText('Flag P', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText(/All persons should report on board/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'All the flags' }));
    const dialog = await screen.findByRole('dialog', { name: 'The flags' });
    expect(within(dialog).getAllByRole('listitem')).toHaveLength(18);
  });

  it('a guest’s menu says so and offers to save the account, nothing else asks', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(true)));
    renderHeader();
    fireEvent.click(screen.getAllByRole('button', { name: /My tickets/ })[0]!);
    expect(await screen.findByText('You’re a guest', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Save my account' })).toHaveAttribute('href', '/signup');
    expect(screen.getByRole('menuitem', { name: 'My tickets' })).toHaveAttribute('href', '/tickets');
    expect(screen.getByRole('menuitemcheckbox', { name: 'Sound' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('menuitem', { name: 'Sign out everywhere' })).not.toBeInTheDocument();
  });

  it('an account sees its email and id, and signing out forgets it', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(false)));
    renderHeader();
    fireEvent.click(screen.getAllByRole('button', { name: /My tickets/ })[0]!);
    expect(await screen.findByText('sam@example.com', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText(USER)).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Sign out everywhere' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    expect(loadAuth()).toBeNull();
  });
});
