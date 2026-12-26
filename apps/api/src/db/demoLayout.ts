/** The demo arena: its sections, prices and seats. No database or network imports, so the web app and its tests can use it too. */
export interface SectionLayout {
  id: string;
  name: string;
  tier: 'floor' | 'lower' | 'upper';
  priceCents: number;
  rows: number;
  seatsPerRow: number;
  /** Centre of the section on a 1000x700 canvas, and rotation in degrees (facing the stage). */
  x: number;
  y: number;
  rotate: number;
}

export const DEMO_EVENT_SLUG = 'midnight-signal-live';

/** A fictional arena layout: two floor blocks, a lower bowl and an upper bowl. */
export const DEMO_LAYOUT: SectionLayout[] = [
  { id: 'FL-A', name: 'Floor A', tier: 'floor', priceCents: 18900, rows: 6, seatsPerRow: 12, x: 400, y: 250, rotate: 0 },
  { id: 'FL-B', name: 'Floor B', tier: 'floor', priceCents: 18900, rows: 6, seatsPerRow: 12, x: 600, y: 250, rotate: 0 },
  { id: '101', name: 'Section 101', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 10, x: 165, y: 300, rotate: -32 },
  { id: '102', name: 'Section 102', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 14, x: 380, y: 420, rotate: 0 },
  { id: '103', name: 'Section 103', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 14, x: 620, y: 420, rotate: 0 },
  { id: '104', name: 'Section 104', tier: 'lower', priceCents: 12900, rows: 7, seatsPerRow: 10, x: 835, y: 300, rotate: 32 },
  { id: '201', name: 'Section 201', tier: 'upper', priceCents: 6900, rows: 6, seatsPerRow: 18, x: 300, y: 575, rotate: -8 },
  { id: '202', name: 'Section 202', tier: 'upper', priceCents: 6900, rows: 6, seatsPerRow: 18, x: 700, y: 575, rotate: 8 },
];

const ROW_LABELS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';

/** Every seat the demo event has, in insert order: row A is nearest the stage. */
export function demoSeats(): { section: string; row: string; number: number; priceCents: number }[] {
  const out: { section: string; row: string; number: number; priceCents: number }[] = [];
  for (const s of DEMO_LAYOUT) {
    for (let r = 0; r < s.rows; r++) {
      for (let n = 1; n <= s.seatsPerRow; n++)
        out.push({ section: s.id, row: ROW_LABELS[r]!, number: n, priceCents: s.priceCents });
    }
  }
  return out;
}
