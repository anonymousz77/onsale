import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/lib/redis.js';

// A TCP server that accepts connections and never answers: a hung Redis.
let server: Server;
const sockets: Socket[] = [];
let port = 0;

beforeAll(async () => {
  server = createServer((socket) => sockets.push(socket));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as { port: number }).port;
});
afterAll(async () => {
  sockets.forEach((s) => s.destroy());
  await new Promise((resolve) => server.close(resolve));
});

describe('timeouts', () => {
  it('a Redis command against a server that never answers fails within the command timeout', async () => {
    const redis = createRedis(`redis://127.0.0.1:${port}`, { commandTimeoutMs: 300 });
    redis.on('error', () => undefined);
    const started = Date.now();
    try {
      await expect(redis.get('anything')).rejects.toThrow(/timed out/i);
      expect(Date.now() - started).toBeLessThan(1500);
    } finally {
      redis.disconnect();
    }
  });
});
