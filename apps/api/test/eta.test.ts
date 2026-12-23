import { describe, expect, it } from 'vitest';
import { etaSeconds } from '../src/queue/eta.js';

describe('queue ETA', () => {
  it('uses the configured rate until a rate has been observed', () => {
    expect(etaSeconds(100, null, 25)).toBe(4);
  });

  it('uses the observed rate when the store is full and admission has slowed', () => {
    expect(etaSeconds(100, 5, 25)).toBe(20);
  });

  it('never promises faster than the configured rate, and never divides by a stalled rate', () => {
    expect(etaSeconds(100, 80, 25)).toBe(4);
    expect(etaSeconds(100, 0, 25)).toBe(200); // floored at 1/50 of the configured rate
  });
});
