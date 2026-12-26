/** The arena as numbers. Metres. The stage is at -z, the audience looks towards -z. */
export type Seat = {
  index: number; section: string; row: number; seat: number;
  x: number; y: number; z: number; rot: number; tier: 'floor' | 'lower' | 'upper';
  /** What the API calls them, when that is not the number. Set by match.ts; use seatName() to print a seat. */
  rowLabel?: string; seatLabel?: string;
};
export const FOCUS = { x: 0, z: -6 };          // centre of the bowl's arcs
export const LOWER = { r0: 13.7, rows: 7, tread: 1.0, rise: 0.52, base: 0.9 };
export const UPPER = { r0: 22.4, rows: 6, tread: 1.0, rise: 0.66, base: 6.0 };
export const STAGE = { w: 23, d: 9, h: 1.5, front: -7.6 };
const D = Math.PI / 180, AISLE = 2.6 * D;
const LP = 0.0478, UP = 0.0322;                // radians per seat, lower and upper
const half = AISLE / 2, w14 = 14 * LP, w10 = 10 * LP, w18 = 18 * UP;

type Section = { name: string; tier: Seat['tier']; rows: number; cols: number; x0?: number; a0?: number; step?: number };
/** An array on purpose: object keys such as '101' would be re-ordered ahead of 'Floor A'. */
export const SECTIONS: Section[] = [
  { name: 'Floor A', tier: 'floor', rows: 6, cols: 12, x0: -10.6 },
  { name: 'Floor B', tier: 'floor', rows: 6, cols: 12, x0: 1.0 },
  { name: '101', tier: 'lower', rows: 7, cols: 10, a0: -(half + w14 + AISLE + w10), step: LP },
  { name: '102', tier: 'lower', rows: 7, cols: 14, a0: -(half + w14), step: LP },
  { name: '103', tier: 'lower', rows: 7, cols: 14, a0: half, step: LP },
  { name: '104', tier: 'lower', rows: 7, cols: 10, a0: half + w14 + AISLE, step: LP },
  { name: '201', tier: 'upper', rows: 6, cols: 18, a0: -(half + w18), step: UP },
  { name: '202', tier: 'upper', rows: 6, cols: 18, a0: half, step: UP },
];
/** Angles of the stair aisles, for the geometry. */
export const AISLES = { lower: [0, half + w14 + half, -(half + w14 + half)], upper: [0] };
export const LOWER_SPAN = half + w14 + AISLE + w10 + 1.2 * D;
export const UPPER_SPAN = half + w18 + 1.2 * D;

export function buildSeats(): Seat[] {
  const out: Seat[] = [];
  for (const s of SECTIONS) {
    for (let r = 0; r < s.rows; r++) for (let c = 0; c < s.cols; c++) {
      const base = { index: out.length, section: s.name, row: r + 1, seat: c + 1, tier: s.tier };
      if (s.tier === 'floor') {
        out.push({ ...base, x: s.x0! + 0.4 + c * 0.8, y: 0, z: -4.1 + r * 1.12, rot: 0 });
      } else {
        const t = s.tier === 'lower' ? LOWER : UPPER;
        const a = s.a0! + (c + 0.5) * s.step!, R = t.r0 + (r + 0.55) * t.tread;
        out.push({ ...base, x: FOCUS.x + R * Math.sin(a), y: t.base + r * t.rise, z: FOCUS.z + R * Math.cos(a), rot: a });
      }
    }
  }
  return out; // 696 seats
}
