import './instrument.js'; // first, so error monitoring sees everything after it
import { loadEnvFiles } from './lib/loadEnv.js';
import { loadConfig } from './config.js';
import { createPool } from './db/pool.js';
import { attachDatabasePool } from '@vercel/functions';
import { assertSchemaCurrent } from './db/migrate.js';
import { ensureDatabase, ensureRedis, StartupError } from './db/preflight.js';
import { createRedis } from './lib/redis.js';
import { buildApp, createServices } from './buildApp.js';
import { startMaintenance } from './maintenance.js';

loadEnvFiles();

function fail(err: unknown): never {
  if (err instanceof StartupError || (err instanceof Error && err.message.startsWith('Invalid environment'))) {
    console.error(`\n✖ Onsale API could not start\n\n  ${(err as Error).message}\n`);
  } else {
    console.error(err);
  }
  process.exit(1);
}

const config = (() => {
  try {
    return loadConfig();
  } catch (err) {
    return fail(err);
  }
})();

await ensureDatabase(config.DATABASE_URL, { createIfMissing: config.NODE_ENV !== 'production' }).catch(fail);
await ensureRedis(config.REDIS_URL).catch(fail);
const db = createPool(config.DATABASE_URL, {
  connectTimeoutMs: config.PG_CONNECT_TIMEOUT_MS,
  statementTimeoutMs: config.PG_STATEMENT_TIMEOUT_MS,
  idleInTransactionTimeoutMs: config.PG_IDLE_IN_TX_TIMEOUT_MS,
  max: config.PG_POOL_MAX,
  pooler: config.DATABASE_POOLER,
});
// On Vercel, keeps a suspended function alive just long enough to close idle connections.
attachDatabasePool(db);
const redis = createRedis(config.REDIS_URL, {
  commandTimeoutMs: config.REDIS_COMMAND_TIMEOUT_MS,
  connectTimeoutMs: config.REDIS_CONNECT_TIMEOUT_MS,
});

// Migrations and the demo seed run in the release step (npm run release), never at boot.
await assertSchemaCurrent(db).catch(fail);

const bootLog = { error: (o: object, msg: string) => console.error(msg, o) };
const services = createServices(config, db, redis, bootLog);
const app = await buildApp(services);

// Long-running servers settle stuck orders and purge old keys on a timer. Serverless
// deployments set MAINTENANCE_INTERVAL_MS=0 (the Vercel default) and rely on traffic
// triggers plus the scheduled POST /internal/maintenance instead.
const stopMaintenance =
  config.MAINTENANCE_INTERVAL_MS > 0
    ? startMaintenance(services, { intervalMs: config.MAINTENANCE_INTERVAL_MS, log: app.log })
    : async () => undefined;

// Not awaited: on Vercel the platform takes over listen() and its promise never settles,
// so awaiting it would keep this module, and every request, from ever finishing loading.
// A real failure to listen (port in use) still stops the process.
app.listen({ port: config.PORT, host: config.HOST }).catch(fail);

// Graceful shutdown: stop taking traffic, let in-flight checkouts finish, then close pools.
let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'shutting down');
    // A hung dependency must not keep a stopping process alive forever.
    const deadline = setTimeout(() => {
      app.log.error({ timeoutMs: config.SHUTDOWN_TIMEOUT_MS }, 'shutdown deadline passed, exiting');
      process.exit(1);
    }, config.SHUTDOWN_TIMEOUT_MS);
    deadline.unref();
    // Stop taking requests and drain in-flight ones while background work winds down.
    services.simulator.stop();
    await Promise.all([app.close(), stopMaintenance()]);
    await Promise.allSettled([db.end(), redis.quit()]);
    process.exit(0);
  });
}
