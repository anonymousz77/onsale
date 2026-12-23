import { buildSeats, SECTIONS, type Seat } from './layout';

export type ApiSeat = { id: string; section: string; row: string | number; seat: string | number };
const plain = (s: string) => { const t = s.toLowerCase().replace(/section|sec|[^a-z0-9]/g, ''), f = t.match(/^(?:floor|fl|f)?([ab])$/); return f ? `floor${f[1]}` : t; };
const inOrder = (v: (string | number)[]) => [...new Set(v.map(String))].sort((a, b) => a.length - b.length || a.localeCompare(b, 'en', { numeric: true }));

/**
 * Finds every API seat in the arena, whatever its rows and seats are called: "C", "03" or 3 all work, because it goes by order.
 * Row 1 is the row nearest the stage and seat 1 is on the left as you face the stage; pass flipRows or flipSeats if the API counts the other way.
 * Throws when anything does not fit, so a unit test catches it; the pages then use Plan and List without the arena.
 */
export function matchSeats(api: ApiSeat[], { flipRows = false, flipSeats = false } = {}) {
  const seats: Seat[] = buildSeats(), ids: string[] = Array(seats.length), at = new Map<string, number>(), where = new Map(seats.map((s) => [`${plain(s.section)}|${s.row}|${s.seat}`, s.index]));
  const bySection = new Map<string, ApiSeat[]>(); for (const a of api) (bySection.get(plain(a.section)) ?? bySection.set(plain(a.section), []).get(plain(a.section))!).push(a);
  for (const sec of SECTIONS) {
    const list = bySection.get(plain(sec.name)); if (!list) throw new Error(`The API has no section called ${sec.name}`);
    const rows = inOrder(list.map((a) => a.row)); if (rows.length !== sec.rows) throw new Error(`${sec.name}: expected ${sec.rows} rows, got ${rows.length}`);
    for (const [r, row] of rows.entries()) {
      const inRow = list.filter((a) => String(a.row) === row), nums = inOrder(inRow.map((a) => a.seat)); if (nums.length !== sec.cols || inRow.length !== sec.cols) throw new Error(`${sec.name}, row ${row}: expected ${sec.cols} seats, got ${inRow.length}`);
      for (const a of inRow) {
        const n = nums.indexOf(String(a.seat)), i = where.get(`${plain(sec.name)}|${flipRows ? sec.rows - r : r + 1}|${flipSeats ? sec.cols - n : n + 1}`)!;
        ids[i] = a.id; at.set(a.id, i); seats[i] = { ...seats[i]!, rowLabel: row, seatLabel: String(a.seat) };
      }
    }
  }
  if (at.size !== seats.length || api.length !== seats.length) throw new Error(`Expected ${seats.length} different seats, got ${at.size} of ${api.length}`);
  return { /** the arena's seats, carrying the API's own row and seat names */ seats, /** API id for an arena index */ ids, /** arena index for an API id */ at };
}
