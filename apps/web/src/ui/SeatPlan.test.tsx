import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { buildSeats } from '../world/layout';
import { SeatPlan } from './SeatPlan';

describe('SeatPlan', () => {
  it('names every row, so a screen reader says which row it has walked into', () => {
    const seats = buildSeats();
    render(<SeatPlan seats={seats} states={seats.map(() => 'available')} price={() => 129} focus={0} onPoint={() => {}} onToggle={() => {}} />);
    const first = seats[0]!;
    const name = `${/^\d/.test(first.section) ? `Section ${first.section}` : first.section}, Row ${first.rowLabel ?? first.row}`;
    expect(screen.getByRole('row', { name })).toBeInTheDocument();
    expect(screen.getAllByRole('row').every((r) => r.getAttribute('aria-label'))).toBe(true);
  });
});
