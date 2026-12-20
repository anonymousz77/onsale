import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export interface PoolTimeouts {
  connectTimeoutMs?: number;
  statementTimeoutMs?: number;
  idleInTransactionTimeoutMs?: number;
}

export function createPool(connectionString: string, timeouts: PoolTimeouts = {}): Db {
  const needsTls = /sslmode=require|neon\.tech|render\.com/.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: timeouts.connectTimeoutMs ?? 5_000,
    ssl: needsTls ? { rejectUnauthorized: true } : undefined,
  });
  // Server-side timeouts are set with SET after connecting, not as startup parameters:
  // PgBouncer-style poolers refuse startup parameters they don't track, so passing them
  // there would make every connection fail. The client runs this before any other query.
  const statementMs = Math.trunc(timeouts.statementTimeoutMs ?? 5_000);
  const idleInTxMs = Math.trunc(timeouts.idleInTransactionTimeoutMs ?? 10_000);
  pool.on('connect', (client) => {
    client
      .query(`SET statement_timeout = ${statementMs}; SET idle_in_transaction_session_timeout = ${idleInTxMs}`)
      .catch(() => undefined);
  });
  return pool;
}

/** Run `fn` inside a transaction, committing on success and rolling back on any error. */
export async function withTx<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
