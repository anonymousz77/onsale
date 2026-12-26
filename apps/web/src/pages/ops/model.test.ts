import { describe, expect, it } from 'vitest';
import type { Stats } from '../../lib/api';
import { crowdState, formatClock, keep, owners, rateAt, series, value, valueText } from './model';

const at = (t: number, over: { admitted?: number; sold?: number; waiting?: number; revenue?: number } = {}): Stats => ({
  queue: { waiting: over.waiting ?? 0, active: 0, joined: 0, admitted: over.admitted ?? 0, abandoned: 0, admitRatePerSec: 25, maxActive: 400 },
  sales: { paidOrders: 0, failedOrders: 0, pendingOrders: 0, revenueCents: over.revenue ?? 0, ticketsSold: over.sold ?? 0, oversold: 0, capacity: 696, held: 0 },
  simulator: { activeBots: 0, runTotal: 0, nextRunAt: null, enabled: true, maxBots: 300 },
  generatedAt: t,
});

describe('owners: the three bars', () => {
  it('splits the house into no owner yet, one owner and two or more', () => {
    expect(owners({ capacity: 696, ticketsSold: 404, oversold: 0 })).toEqual({ none: 292, one: 404, two: 0 });
  });
  it('counts a seat sold twice once, in the third bar, and not in the second', () => {
    // 10 tickets for 9 different seats: 8 seats with one owner, 1 with two.
    expect(owners({ capacity: 696, ticketsSold: 10, oversold: 1 })).toEqual({ none: 687, one: 8, two: 1 });
  });
});

describe('rates from successive polls', () => {
  it('measures let in each second from the change in admitted over the last few samples', () => {
    const h = [at(0, { admitted: 0 }), at(1000, { admitted: 25 }), at(2000, { admitted: 50 })];
    expect(rateAt(h, h.length - 1, (s) => s.queue.admitted)).toBe(25);
  });
  it('is unknown with a single sample, rather than an invented 0', () => {
    expect(value('letIn', [at(0)])).toBeNull();
    expect(valueText('letIn', null)).toBe('—');
  });
  it('never goes negative after a reset brings the counters back down', () => {
    const h = [at(0, { sold: 600 }), at(1000, { sold: 0 })];
    expect(rateAt(h, 1, (s) => s.sales.ticketsSold)).toBe(0);
  });
});

describe('series and history', () => {
  it('draws the samples kept in memory, oldest first', () => {
    const h = [at(0, { waiting: 3 }), at(1000, { waiting: 5 }), at(2000, { waiting: 4 })];
    expect(series('waiting', h)).toEqual([3, 5, 4]);
  });
  it('keeps a new sample only once, and only the most recent ones', () => {
    let h: Stats[] = [];
    for (let i = 0; i < 70; i++) h = keep(h, at(i * 1000));
    h = keep(h, at(69_000));
    expect(h).toHaveLength(40);
    expect(h[h.length - 1]!.generatedAt).toBe(69_000);
  });
  it('formats money and rates the way the panel prints them', () => {
    expect(valueText('revenue', 5_120_400)).toBe('$51,204');
    expect(valueText('soldRate', 2.345)).toBe('2.3');
    expect(valueText('soldRate', 12.4)).toBe('12');
    expect(valueText('waiting', 1800)).toBe('1,800');
  });
});

describe('crowdState: what the release button says', () => {
  const now = 1_000_000;
  const sim = (o: Partial<Stats['simulator']>) => ({ ...at(now).simulator, ...o });
  it('is ready when nothing runs and there is no cooldown', () => {
    expect(crowdState({ simulator: sim({}), soldOut: false, now })).toEqual({ kind: 'ready' });
  });
  it('shows a running crowd as buyers finished out of the total', () => {
    expect(crowdState({ simulator: sim({ runTotal: 250, activeBots: 238 }), soldOut: false, now })).toEqual({ kind: 'running', left: 238, total: 250 });
  });
  it('waits for the real cooldown once the crowd is through', () => {
    expect(crowdState({ simulator: sim({ nextRunAt: now + 160_000 }), soldOut: false, now })).toEqual({ kind: 'cooldown', until: now + 160_000 });
    expect(crowdState({ simulator: sim({ nextRunAt: now - 1 }), soldOut: false, now })).toEqual({ kind: 'ready' });
  });
  it('says the crowd is through for a moment before the cooldown', () => {
    expect(crowdState({ simulator: sim({ nextRunAt: now + 9000 }), soldOut: false, now, through: { total: 250, until: now + 2000 } })).toEqual({ kind: 'through', total: 250 });
  });
  it('cannot release into a sold-out sale', () => {
    expect(crowdState({ simulator: sim({}), soldOut: true, now })).toEqual({ kind: 'soldout' });
  });
  it('counts the step the server answered while stats catch up', () => {
    expect(crowdState({ simulator: sim({}), soldOut: false, now, launched: 120 })).toEqual({ kind: 'running', left: 120, total: 120 });
    expect(crowdState({ simulator: sim({}), soldOut: false, now, sending: 250 })).toEqual({ kind: 'sending', total: 250 });
  });
});

describe('formatClock', () => {
  it('prints the time of the last update on a 24-hour clock', () => {
    expect(formatClock(new Date(2026, 11, 23, 14, 2, 11).getTime())).toBe('14:02:11');
  });
});
