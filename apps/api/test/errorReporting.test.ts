import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { AppError } from '../src/lib/errors.js';
import { createBackground } from '../src/lib/background.js';
import { setup, type TestContext } from './helpers.js';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());

describe('error reporting', () => {
  it('reports an unexpected 500 once, and never a client error', async () => {
    const reportError = vi.fn();
    const app = await buildApp({ ...ctx.services, reportError });
    app.get('/boom', async () => {
      throw new Error('database fell over');
    });
    app.get('/nope', async () => {
      throw new AppError(409, 'seat_held', 'Someone else is holding that seat.');
    });
    try {
      expect((await app.inject({ url: '/boom' })).statusCode).toBe(500);
      expect((await app.inject({ url: '/nope' })).statusCode).toBe(409);
      expect((await app.inject({ url: '/no-such-route' })).statusCode).toBe(404);
      expect(reportError).toHaveBeenCalledTimes(1);
      expect(reportError.mock.calls[0]![0]).toMatchObject({ message: 'database fell over' });
      expect(reportError.mock.calls[0]![1]).toMatchObject({ method: 'GET', route: '/boom' });
    } finally {
      await app.close();
    }
  });

  it('reports background work that fails, since nothing else would', async () => {
    const onError = vi.fn();
    const log = { error: vi.fn() };
    const failure = new Error('ticket issuing failed');
    createBackground(log, onError)(Promise.reject(failure));
    await vi.waitFor(() => expect(onError).toHaveBeenCalledWith(failure));
    expect(log.error).toHaveBeenCalledOnce();
  });
});
