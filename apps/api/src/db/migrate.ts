import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import type { Db } from './pool.js';
import { StartupError } from './preflight.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

const LOCK_ID = 727001;

/**
 * The newest migration this code needs. A test keeps it equal to the newest file in
 * migrations/, so the running code never has to read that directory (serverless bundles
 * don't ship it).
 */
export const SCHEMA_VERSION = '002_payments.sql';
const LOCK_WAIT_MS = 10 * 60_000;

/**
 * Minimal forward-only migrator. Each .sql file runs once inside a transaction,
 * guarded by an advisory lock so two instances booting at once can't race.
 *
 * Nothing here changes session settings: a migration lifts the statement timeout
 * with SET LOCAL, which ends with its transaction, and the lock is taken by polling
 * (each attempt returns at once) rather than one long blocking wait.
 */
export async function migrate(db: Db, log: (msg: string) => void = console.log): Promise<void> {
  const client = await db.connect();
  try {
    const giveUpAt = Date.now() + LOCK_WAIT_MS;
    for (;;) {
      const { rows } = await client.query<{ locked: boolean }>('SELECT pg_try_advisory_lock($1) AS locked', [LOCK_ID]);
      if (rows[0]?.locked) break;
      if (Date.now() > giveUpAt) throw new Error('Timed out waiting for another instance to finish migrating');
      await new Promise((r) => setTimeout(r, 500));
    }
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(rows.map((r) => r.name));
    const files = (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith('.sql')).sort();

    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = await readFile(path.join(MIGRATIONS_DIR, file), 'utf8');
      await client.query('BEGIN');
      try {
        // A migration may legitimately run longer than the runtime statement timeout.
        await client.query('SET LOCAL statement_timeout = 0');
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        log(`migrated ${file}`);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`, { cause: err });
      }
    }
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_ID]).catch(() => undefined);
    client.release();
  }
}

/**
 * Boot check: refuse to serve on a database that hasn't been migrated to this code's
 * schema. Migrations run in the release step, never at boot.
 */
export async function assertSchemaCurrent(db: Db): Promise<void> {
  const current = await db
    .query<{ current: boolean }>('SELECT EXISTS (SELECT 1 FROM schema_migrations WHERE name = $1) AS current', [SCHEMA_VERSION])
    .then((r) => r.rows[0]?.current === true)
    .catch((err: { code?: string }) => {
      if (err.code === '42P01') return false; // never migrated: no schema_migrations table
      throw err;
    });
  if (!current) {
    throw new StartupError(
      `The database schema is behind this code (needs ${SCHEMA_VERSION}). Run the release step first: npm run release`,
    );
  }
}

// Run directly (`npm run migrate`). pathToFileURL handles Windows paths (file:///F:/...).
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { loadEnvFiles } = await import('../lib/loadEnv.js');
  loadEnvFiles();
  const { createPool } = await import('./pool.js');
  const { loadConfig } = await import('../config.js');
  const db = createPool(loadConfig().DATABASE_URL);
  await migrate(db);
  await db.end();
}
