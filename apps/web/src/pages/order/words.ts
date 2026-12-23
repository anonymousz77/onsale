import type { EventInfo, OrderView } from '../../lib/api';

type SeatRef = OrderView['seats'][number];

/** The order number people read: the first eight characters of the id, in two groups. 8F2A-C1D9. */
export function orderNumber(orderId: string): string {
  const s = orderId.replace(/-/g, '').slice(0, 8).toUpperCase();
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** Money with its cents, always: $258.00. */
export const dollars = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2 }).format(cents / 100);

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "8", "8 and 9", "8, 9 and 10". */
export function andList(items: (string | number)[]): string {
  const a = items.map(String);
  return a.length <= 1 ? (a[0] ?? '') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`;
}

/** The section's name as the API's layout gives it ("Section 103", "Floor B"), falling back to the id. */
export function sectionNamer(event: Pick<EventInfo, 'layout'> | undefined) {
  const names = new Map(event?.layout.map((s) => [s.id, s.name]) ?? []);
  return (id: string) => names.get(id) ?? (/^\d/.test(id) ? `Section ${id}` : id);
}

/** What a ticket prints as its section: "103" (it adds "Section" itself) or "Floor B". */
export const ticketSection = (name: string) => name.replace(/^Section /, '');

/** "Section 103, Row 4, Seats 8 and 9", with one group for each row. */
export function seatWords(seats: SeatRef[], name: (id: string) => string): string {
  if (!seats.length) return 'No seats';
  const groups = new Map<string, { section: string; row: string; nums: number[] }>();
  for (const s of seats) {
    const k = `${s.section}|${s.row}`;
    const g = groups.get(k) ?? { section: s.section, row: s.row, nums: [] };
    g.nums.push(s.number);
    groups.set(k, g);
  }
  let last = '';
  return [...groups.values()]
    .map((g) => {
      const nums = [...g.nums].sort((a, b) => a - b);
      const seat = `${nums.length > 1 ? 'Seats' : 'Seat'} ${andList(nums)}`;
      const head = g.section === last ? '' : `${name(g.section)}, `;
      last = g.section;
      return `${head}Row ${g.row}, ${seat}`;
    })
    .join('; ');
}

/** The three halyards on a ticket row: section, row and seats, spelled in flags (kept short enough to fit). */
export function halyards(seats: SeatRef[], name: (id: string) => string): [string, string, string] {
  const first = seats[0];
  if (!first) return ['', '', ''];
  const inRow = seats.filter((s) => s.section === first.section && s.row === first.row).map((s) => s.number).sort((a, b) => a - b);
  const all = inRow.join('');
  return [ticketSection(name(first.section)).replace(/^Floor /, ''), first.row, all.length <= 3 ? all : String(inRow[0])];
}

/** "Tue 19 January" */
export const dayWords = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long' }).format(new Date(iso));

/** "Wed 23 December, 10:04" */
export const timeWords = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** The test card on the receipt, in plain words. */
export function cardWords(method: string | null): string | null {
  if (!method) return null;
  if (method === 'pm_card_visa') return 'Visa test card';
  if (method === 'pm_card_visa_slow') return 'Slow test card';
  if (method === 'pm_card_chargeDeclined') return 'Declined test card';
  return 'Test card';
}

/** The act, as the API names the event: "Midnight Signal — Live in Concert" gives "Midnight Signal". */
export const actName = (event: Pick<EventInfo, 'name'>) => event.name.split(' — ')[0] ?? event.name;
