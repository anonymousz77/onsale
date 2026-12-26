import { describe, expect, it } from 'vitest';
import { demoSeats } from '../../../api/src/db/demoLayout';
import { matchSeats } from './match';

/** The real seed: every catalog seat must find its place in the arena, row A nearest the stage. */
const api = demoSeats().map((s, i) => ({ id: `seat-${i}`, section: s.section, row: s.row, seat: s.number }));

describe('matchSeats on the seed data', () => {
  it('places all 696 seats, each once', () => {
    const house = matchSeats(api);
    expect(house.ids).toHaveLength(696);
    expect(new Set(house.ids).size).toBe(696);
    expect(house.at.size).toBe(696);
  });

  it('keeps the API names: Floor A row A seat 1 is the front-left floor seat', () => {
    const house = matchSeats(api);
    const i = house.at.get('seat-0')!;
    const seat = house.seats[i]!;
    expect(seat).toMatchObject({ section: 'Floor A', row: 1, seat: 1, rowLabel: 'A', seatLabel: '1' });
  });

  it('puts every section where the API says, with its own row count', () => {
    const house = matchSeats(api);
    for (const [k, s] of demoSeats().entries()) {
      const placed = house.seats[house.at.get(`seat-${k}`)!]!;
      expect(placed.rowLabel).toBe(s.row);
      expect(placed.seatLabel).toBe(String(s.number));
      expect(placed.section.replace('Floor ', 'FL-')).toBe(s.section);
    }
  });

  it('throws when a seat is missing, so the pages can fall back to Plan and List', () => {
    expect(() => matchSeats(api.slice(1))).toThrow();
  });
});
