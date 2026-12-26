import { money, type Stats } from '../../lib/api';

/** Samples kept in memory for the trend lines: the page's own polls, never an invented history. */
export const SAMPLES = 40;

/** Adds a poll to the history once (the API caches stats for a second, so the same snapshot can come back). */
export function keep(history: Stats[], next: Stats): Stats[] {
  const last = history[history.length - 1];
  if (last && last.generatedAt === next.generatedAt) return history;
  return [...history, next].slice(-SAMPLES);
}

/** Per second, over the last few samples up to `i`. Never negative: a reset brings the counters back to 0. */
export function rateAt(history: Stats[], i: number, read: (s: Stats) => number): number {
  const first = history[Math.max(0, i - 5)];
  const last = history[i];
  if (!first || !last || first === last) return 0;
  const secs = (last.generatedAt - first.generatedAt) / 1000;
  return secs > 0 ? Math.max(0, (read(last) - read(first)) / secs) : 0;
}

export type MetricKey = 'waiting' | 'letIn' | 'left' | 'shopping' | 'carts' | 'sold' | 'soldRate' | 'revenue' | 'limbo' | 'bots' | 'joined';

const COUNTS: Record<Exclude<MetricKey, 'letIn' | 'soldRate'>, (s: Stats) => number> = {
  waiting: (s) => s.queue.waiting,
  left: (s) => s.queue.abandoned,
  shopping: (s) => s.queue.active,
  carts: (s) => s.sales.held,
  sold: (s) => s.sales.ticketsSold,
  revenue: (s) => s.sales.revenueCents,
  limbo: (s) => s.sales.pendingOrders,
  bots: (s) => s.simulator.activeBots,
  joined: (s) => s.queue.joined,
};
const RATES = { letIn: (s: Stats) => s.queue.admitted, soldRate: (s: Stats) => s.sales.ticketsSold };

/** The latest value, or null when it can't be known yet (a rate needs two polls). */
export function value(key: MetricKey, history: Stats[]): number | null {
  const i = history.length - 1;
  if (i < 0) return null;
  if (key === 'letIn' || key === 'soldRate') return i < 1 ? null : rateAt(history, i, RATES[key]);
  return COUNTS[key](history[i]!);
}

/** Every sample in the history, oldest first. Rates start from the second sample. */
export function series(key: MetricKey, history: Stats[]): number[] {
  if (key === 'letIn' || key === 'soldRate') return history.slice(1).map((_, k) => rateAt(history, k + 1, RATES[key]));
  return history.map(COUNTS[key]);
}

const whole = new Intl.NumberFormat('en-US');
export function valueText(key: MetricKey, n: number | null): string {
  if (n === null) return '—';
  if (key === 'revenue') return money(n);
  if (key === 'letIn' || key === 'soldRate') return n >= 10 || n === 0 ? whole.format(Math.round(n)) : n.toFixed(1);
  return whole.format(n);
}

export interface Metric {
  key: MetricKey;
  flag: string;
  name: string;
}
/** The plan's four groups (9.8). Each row's flag is chosen by eye, not by meaning. The twelfth number is the heading on the left. */
export const GROUPS: { name: string; rows: Metric[] }[] = [
  {
    name: 'The line',
    rows: [
      { key: 'waiting', flag: 'Q', name: 'Waiting in line' },
      { key: 'letIn', flag: 'C', name: 'Let in each second' },
      { key: 'left', flag: 'O', name: 'Left the line' },
    ],
  },
  {
    name: 'The floor',
    rows: [
      { key: 'shopping', flag: 'H', name: 'Shopping now' },
      { key: 'carts', flag: 'X', name: 'Seats in carts' },
    ],
  },
  {
    name: 'The till',
    rows: [
      { key: 'sold', flag: 'P', name: 'Tickets sold' },
      { key: 'soldRate', flag: 'G', name: 'Sold each second' },
      { key: 'revenue', flag: 'J', name: 'Revenue' },
      { key: 'limbo', flag: 'D', name: 'Payments in limbo' },
    ],
  },
  {
    name: 'The crowd',
    rows: [
      { key: 'bots', flag: 'S', name: 'Simulated buyers' },
      { key: 'joined', flag: 'E', name: 'Joined in total' },
    ],
  },
];

/**
 * Seats by how many paid orders own them. The API counts tickets sold and the extra sales of a seat
 * (tickets minus distinct seats); each seat sold twice is one seat in the third bar and two tickets.
 */
export function owners(sales: Pick<Stats['sales'], 'capacity' | 'ticketsSold' | 'oversold'>) {
  const two = Math.max(0, sales.oversold);
  const one = Math.max(0, sales.ticketsSold - 2 * two);
  return { none: Math.max(0, sales.capacity - one - two), one, two };
}

export type Crowd =
  | { kind: 'ready' }
  | { kind: 'sending'; total: number }
  | { kind: 'running'; left: number; total: number }
  | { kind: 'through'; total: number }
  | { kind: 'cooldown'; until: number }
  | { kind: 'soldout' };

export const running = (sim: Stats['simulator']) => sim.runTotal > 0 || sim.activeBots > 0;

/**
 * What the release button shows. `sending` is a request in flight; `launched` is a crowd the server
 * has accepted that the stats have not shown yet; `through` is a run that just finished.
 */
export function crowdState({
  simulator,
  soldOut,
  now,
  sending,
  launched,
  through,
}: {
  simulator: Stats['simulator'];
  soldOut: boolean;
  now: number;
  sending?: number | null;
  launched?: number | null;
  through?: { total: number; until: number } | null;
}): Crowd {
  if (sending) return { kind: 'sending', total: sending };
  if (running(simulator)) {
    const total = Math.max(simulator.runTotal, simulator.activeBots);
    return { kind: 'running', left: simulator.activeBots, total };
  }
  if (launched) return { kind: 'running', left: launched, total: launched };
  if (through && through.until > now) return { kind: 'through', total: through.total };
  if (soldOut) return { kind: 'soldout' };
  if (simulator.nextRunAt !== null && simulator.nextRunAt > now) return { kind: 'cooldown', until: simulator.nextRunAt };
  return { kind: 'ready' };
}

const clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
export const formatClock = (ms: number) => clock.format(ms);
