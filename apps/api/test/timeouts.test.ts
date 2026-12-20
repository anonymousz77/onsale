import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/lib/redis.js';
import { createPool } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { TEST_DB_URL } from './helpers.js';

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

describe('Postgres timeouts behind a pooler', () => {
  it('are applied after connecting, never as startup parameters a pooler would refuse', async () => {
    // A pass-through proxy that records the parameters in each client's startup packet.
    const target = new URL(TEST_DB_URL);
    const seen: string[][] = [];
    const proxy = createServer((client) => {
      const upstream = connect(Number(target.port || 5432), target.hostname);
      client.once('data', (first: Buffer) => {
        const fields = first.subarray(8).toString('utf8').split('\0').filter(Boolean);
        seen.push(fields.filter((_: string, i: number) => i % 2 === 0)); // keys only
        upstream.write(first);
        client.pipe(upstream).pipe(client);
      });
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const viaProxy = new URL(TEST_DB_URL);
    viaProxy.hostname = '127.0.0.1';
    viaProxy.port = String((proxy.address() as { port: number }).port);
    const db = createPool(viaProxy.toString(), { statementTimeoutMs: 1234, idleInTransactionTimeoutMs: 4321 });
    try {
      const { rows } = await db.query('SHOW statement_timeout');
      expect(rows[0].statement_timeout).toBe('1234ms');
      expect(seen[0]).not.toContain('statement_timeout');
      expect(seen[0]).not.toContain('idle_in_transaction_session_timeout');
    } finally {
      await db.end();
      proxy.close();
    }
  });
});

describe('migrations and timeouts', () => {
  it('migrating leaves the pooled connection with its runtime statement timeout', async () => {
    const db = createPool(TEST_DB_URL, { statementTimeoutMs: 1234 });
    db.options.max = 1; // the migration and the check below share one connection
    try {
      await migrate(db, () => undefined);
      const { rows } = await db.query('SHOW statement_timeout');
      expect(rows[0].statement_timeout).toBe('1234ms');
    } finally {
      await db.end();
    }
  });
});
