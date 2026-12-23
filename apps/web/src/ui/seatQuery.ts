import type { Seat } from '../world/layout';
export type Query = { section?: string; row?: string; seat?: string; count?: number; under?: number; cheapest?: boolean };

/** "102 row 4", "floor a", "3 together under $130", "cheapest pair". Unknown words are ignored. */
export function parseSeatQuery(text: string): Query {
  const t = text.toLowerCase().replace(/[,$]/g, ' ').replace(/\s+/g, ' ').trim(), q: Query = {};
  const take = (re: RegExp) => t.match(re)?.[1];
  const under = take(/(?:under|below|max|less than|up to)\s*(\d+)/); if (under) q.under = +under;
  const row = take(/\brow\s*(\d+|[a-z]{1,2}\b)/); if (row) q.row = row;
  const seat = take(/\bseat\s*(\d+)/); if (seat) q.seat = seat;
  const words: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, pair: 2 };
  const many = take(/\b(\d|one|two|three|four|five|six|seven|eight)\s*(?:seats?\s*)?(?:together|of us|people|tickets?|seats?)/) ?? (/\b(?:pair|two)\b/.test(t) ? 'pair' : undefined);
  if (many) q.count = Math.min(8, words[many] ?? +many);
  if (/\bcheap/.test(t)) q.cheapest = true;
  const floor = take(/\bfloor\s*([ab])\b/); if (floor) q.section = `Floor ${floor.toUpperCase()}`;
  const sec = take(/\b(10[1-4]|20[12])\b/); if (sec && +sec !== q.under) q.section = sec;
  return q;
}
export type Match = { seats: number[]; section: string; row: string; from: string; to: string; each: number };
const rowOf = (s: Seat) => s.rowLabel ?? String(s.row), seatOf = (s: Seat) => s.seatLabel ?? String(s.seat);
/** Best adjacent runs of open seats for a query, cheapest then closest first, one per row. */
export function findSeats(q: Query, seats: Seat[], open: (i: number) => boolean, price: (s: Seat) => number, limit = 6): Match[] {
  const need = q.count ?? 1, out: Match[] = [], rows = new Map<string, Seat[]>();
  for (const s of seats) {
    if ((q.section && s.section !== q.section) || (q.row && rowOf(s).toLowerCase() !== q.row) || (q.under && price(s) > q.under)) continue;
    const k = `${s.section}|${s.row}`; (rows.get(k) ?? rows.set(k, []).get(k)!).push(s);
  }
  for (const r of rows.values()) {
    const mid = (r.length + 1) / 2; let best: Seat[] | null = null, score = Infinity;
    for (let i = 0; i + need <= r.length; i++) {
      const run = r.slice(i, i + need); if (!run.every((s) => open(s.index)) || (q.seat && !run.some((s) => seatOf(s) === q.seat))) continue;
      const d = Math.abs((run[0]!.seat + run[need - 1]!.seat) / 2 - mid); if (d < score) { score = d; best = run; }
    }
    if (best) out.push({ seats: best.map((s) => s.index), section: best[0]!.section, row: rowOf(best[0]!), from: seatOf(best[0]!), to: seatOf(best[need - 1]!), each: price(best[0]!) });
  }
  const near = (m: Match) => seats[m.seats[0]!]!.row;
  return out.sort((a, b) => (q.cheapest ? a.each - b.each : 0) || near(a) - near(b) || b.each - a.each).slice(0, limit);
}
