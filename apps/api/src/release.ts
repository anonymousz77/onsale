/**
 * Release step: bring the database up to this code's schema, then seed the demo event.
 * Runs once per deploy (Vercel build, container start, CI), never inside request handling.
 *
 *   npm run release             (from source, with tsx)
 *   node dist/release.js        (from a production build)
 *
 * MIGRATION_DATABASE_URL, when set, is used instead of DATABASE_URL: migrations take a
 * session advisory lock, which needs a direct or session-mode connection, not a
 * transaction pooler. SEED_DEMO=false skips the demo seed.
 */
import { loadEnvFiles } from './lib/loadEnv.js';
import { loadConfig } from './config.js';
import { applyRoleTimeouts, createPool } from './db/pool.js';
import { migrate } from './db/migrate.js';
import { seedDemo } from './db/seed.js';
import { ensureDatabase } from './db/preflight.js';

loadEnvFiles();
const config = loadConfig();
const url = process.env.MIGRATION_DATABASE_URL || config.DATABASE_URL;

await ensureDatabase(url, { createIfMissing: config.NODE_ENV !== 'production' });
const db = createPool(url, { connectTimeoutMs: config.PG_CONNECT_TIMEOUT_MS, max: 1, pooler: config.DATABASE_POOLER });
try {
  await migrate(db, (m) => console.log(m));
  if (config.DATABASE_POOLER === 'transaction') {
    // Behind a transaction pooler the runtime can't SET per session; the role carries them.
    await applyRoleTimeouts(db, {
      statementTimeoutMs: config.PG_STATEMENT_TIMEOUT_MS,
      idleInTransactionTimeoutMs: config.PG_IDLE_IN_TX_TIMEOUT_MS,
    });
    console.log('applied role timeouts');
  }
  if (process.env.SEED_DEMO !== 'false') console.log(`seeded demo event ${await seedDemo(db)}`);
} finally {
  await db.end();
}
