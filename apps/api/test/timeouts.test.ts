import { connect, createServer, type Server, type Socket } from 'node:net';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../src/lib/redis.js';
import { applyRoleTimeouts, createPool } from '../src/db/pool.js';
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

describe('session settings', () => {
  it('are in place before a new connection is handed out, without overlapping queries', async () => {
    // pg 9 drops support for queueing a query on a client that is still running one
    // (pg 8 only warns, once per process), so count such overlaps directly.
    type Internal = { activeQuery?: unknown; queryQueue?: unknown[] };
    const proto = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = proto.query;
    let overlaps = 0;
    proto.query = function (this: Internal, ...args: unknown[]) {
      if (this.activeQuery || this.queryQueue?.length) overlaps++;
      return original.apply(this, args);
    };
    const db = createPool(TEST_DB_URL, { statementTimeoutMs: 2345 });
    try {
      const results = await Promise.all([1, 2, 3].map(() => db.query('SHOW statement_timeout')));
      for (const r of results) expect(r.rows[0].statement_timeout).toBe('2345ms');
      expect(overlaps).toBe(0);
    } finally {
      proto.query = original;
      await db.end();
    }
  });

  it('behind a transaction pooler nothing is SET per session; the role carries the timeouts', async () => {
    const admin = createPool(TEST_DB_URL);
    const role = 'onsale_pooler_test';
    await admin.query(`DROP ROLE IF EXISTS ${role}`);
    await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD 'pooler-test'`);
    const asRole = new URL(TEST_DB_URL);
    asRole.username = role;
    asRole.password = 'pooler-test';
    try {
      const setup = createPool(asRole.toString(), { pooler: 'transaction' });
      await applyRoleTimeouts(setup, { statementTimeoutMs: 3456, idleInTransactionTimeoutMs: 6543 });
      await setup.end();

      const db = createPool(asRole.toString(), { pooler: 'transaction', statementTimeoutMs: 1 });
      try {
        const { rows } = await db.query(
          "SELECT current_setting('statement_timeout') AS st, current_setting('idle_in_transaction_session_timeout') AS idle",
        );
        expect(rows[0]).toEqual({ st: '3456ms', idle: '6543ms' });
      } finally {
        await db.end();
      }
    } finally {
      await admin.query(`DROP ROLE IF EXISTS ${role}`);
      await admin.end();
    }
  });
});
