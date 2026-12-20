import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPool, type Db } from '../src/db/pool.js';
import { migrate } from '../src/db/migrate.js';
import { seedDemo } from '../src/db/seed.js';
import { TEST_DB_URL } from './helpers.js';

// Seeding starts from an empty database, so this suite gets its own.
const url = new URL(TEST_DB_URL);
url.pathname = '/onsale_test_seed';
const adminUrl = new URL(TEST_DB_URL);
adminUrl.pathname = '/postgres';

let db: Db;

beforeAll(async () => {
  const admin = createPool(adminUrl.toString());
  await admin.query('DROP DATABASE IF EXISTS onsale_test_seed WITH (FORCE)');
  await admin.query('CREATE DATABASE onsale_test_seed');
  await admin.end();
  db = createPool(url.toString());
  await migrate(db, () => undefined);
});
afterAll(() => db.end());

describe('seed', () => {
  it('seeds running at once leave one demo event with all 696 seats', async () => {
    // Several rounds of concurrent boots, so the race window is actually hit.
    for (let round = 0; round < 5; round++) {
      await db.query('DELETE FROM events');
      const results = await Promise.allSettled(Array.from({ length: 4 }, () => seedDemo(db)));

      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
      const ids = new Set(results.map((r) => (r as PromiseFulfilledResult<string>).value));
      expect(ids.size).toBe(1);
      const { rows } = await db.query(
        `SELECT (SELECT count(*)::int FROM events) AS events, (SELECT count(*)::int FROM seats WHERE event_id = $1) AS seats`,
        [[...ids][0]],
      );
      expect(rows[0]).toEqual({ events: 1, seats: 696 });
    }
  });
});
