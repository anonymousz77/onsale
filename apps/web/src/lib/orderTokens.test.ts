import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadOrderToken, saveOrderToken } from './orderTokens';

describe('order tokens', () => {
  beforeEach(() => localStorage.clear());

  it('are kept in localStorage by order id, so the confirmation page survives a reload or a new tab', () => {
    saveOrderToken('order-1', 'token-1');
    saveOrderToken('order-2', 'token-2');
    expect(loadOrderToken('order-1')).toBe('token-1');
    expect(loadOrderToken('order-2')).toBe('token-2');
    expect(loadOrderToken('order-3')).toBeNull();
  });

  it('keep only the most recent 20 orders', () => {
    for (let i = 0; i < 25; i++) saveOrderToken(`order-${i}`, `token-${i}`);
    expect(loadOrderToken('order-0')).toBeNull();
    expect(loadOrderToken('order-4')).toBeNull();
    expect(loadOrderToken('order-5')).toBe('token-5');
    expect(loadOrderToken('order-24')).toBe('token-24');
  });

  it('still find an order just bought when the browser refuses to store it', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('QuotaExceededError');
    });
    try {
      saveOrderToken('order-private', 'token-private');
      expect(loadOrderToken('order-private')).toBe('token-private');
    } finally {
      setItem.mockRestore();
    }
  });
});
