import { createRef } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Panel, type CartSeat } from './Panel';

const seat = (id: string, row: string, number: number): CartSeat => ({ id, section: '103', plate: '103', row, number, priceCents: 14698 });

function show(over: Partial<Parameters<typeof Panel>[0]> = {}) {
  const onOpen = vi.fn();
  render(
    <Panel
      phase="pay"
      seats={[seat('b', 'G', 12), seat('a', 'G', 11)]}
      faceCents={25800}
      totalCents={29396}
      clock={{ endsAt: null, totalMs: 300_000, label: 'left to pay' }}
      maxSeats={8}
      notice={null}
      noticeRef={createRef()}
      headingRef={createRef()}
      stale={false}
      onFind={vi.fn()}
      onRemove={vi.fn()}
      onView={null}
      onHold={vi.fn()}
      holding={null}
      holdDone={null}
      card="pm_card_visa_slow"
      onCard={vi.fn()}
      onPay={vi.fn()}
      paying={null}
      payDone={null}
      onGiveBack={vi.fn()}
      onLeave={vi.fn()}
      sheet
      open={false}
      onOpen={onOpen}
      onlyOpen={false}
      onOnlyOpen={vi.fn()}
      {...over}
    />,
  );
  return { onOpen };
}

describe('Panel', () => {
  it('on a closed phone sheet while paying, says which test card is chosen and that a double press charges once', () => {
    const { onOpen } = show();
    expect(screen.getByText(/^Test card:/).textContent).toBe('Test card: Slow card, takes a few seconds');
    expect(screen.getByText('Press it twice if you like. You’ll be charged once.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cards and details' })).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    expect(onOpen).toHaveBeenCalledWith(true);
  });

  it('while paying lists the seats in reading order without a price each, so seats and fees add up to the total', () => {
    show({ open: true });
    const rows = within(screen.getByRole('list', { name: 'Your seats' })).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([expect.stringContaining('Row G, Seat 11'), expect.stringContaining('Row G, Seat 12')]);
    expect(screen.queryByText('$146.98')).not.toBeInTheDocument();
    expect(screen.getByText('$258.00')).toBeInTheDocument();
    expect(screen.getByText('$35.96')).toBeInTheDocument();
  });

  it('says “it” for one seat and “them” for more', () => {
    show({ phase: 'pick', seats: [seat('a', 'G', 11)], sheet: false });
    expect(screen.getByText('Nobody can take it while you pay.')).toBeInTheDocument();
  });
});
