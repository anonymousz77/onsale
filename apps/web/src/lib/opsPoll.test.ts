import { describe, expect, it } from 'vitest';
import { opsPollMs } from './hooks';

const stats = (waiting: number, active: number, activeBots: number) => ({
  queue: { waiting, active },
  simulator: { activeBots },
});

describe('opsPollMs', () => {
  it('polls every second while anyone is queued, shopping or simulated', () => {
    expect(opsPollMs(stats(3, 0, 0))).toBe(1000);
    expect(opsPollMs(stats(0, 2, 0))).toBe(1000);
    expect(opsPollMs(stats(0, 0, 5))).toBe(1000);
  });

  it('slows to every 5 s when the onsale is quiet, so an open tab costs little', () => {
    expect(opsPollMs(stats(0, 0, 0))).toBe(5000);
    expect(opsPollMs(undefined)).toBe(5000);
  });
});
