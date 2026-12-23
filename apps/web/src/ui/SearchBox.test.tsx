import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { SearchBox } from './SearchBox';

function Box() {
  const [q, setQ] = useState('');
  return <SearchBox label="Search your orders" placeholder="Order number, section or date" value={q} onChange={setQ} />;
}

describe('SearchBox', () => {
  it('opens from the square into a field that has the focus, and Escape clears and closes it', () => {
    render(<Box />);
    const square = screen.getByRole('button', { name: 'Search your orders' });
    expect(square).toHaveAttribute('aria-expanded', 'false');
    const field = screen.getByRole('textbox', { name: 'Search your orders' });
    expect(field).toHaveAttribute('tabindex', '-1'); // closed: not a tab stop
    fireEvent.click(square);
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute('tabindex', '0');
    fireEvent.change(field, { target: { value: '103' } });
    expect(screen.getByRole('button', { name: 'Clear search' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(field).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Search your orders' })).toHaveAttribute('aria-expanded', 'false');
  });

  it('stays open while it holds words, and the cross clears them', () => {
    render(<Box />);
    fireEvent.click(screen.getByRole('button', { name: 'Search your orders' }));
    const field = screen.getByRole('textbox', { name: 'Search your orders' });
    fireEvent.change(field, { target: { value: 'Jan' } });
    fireEvent.blur(field);
    expect(screen.getByRole('search')).toHaveAttribute('data-open');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(field).toHaveValue('');
    expect(screen.getByRole('search')).not.toHaveAttribute('data-open');
  });
});
