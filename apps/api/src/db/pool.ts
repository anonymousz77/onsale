import pg from 'pg';

export type Db = pg.Pool;
export type Tx = pg.PoolClient;

export interface PoolTimeouts {
  connectTimeoutMs?: number;
  statementTimeoutMs?: number;
  idleInTransactionTimeoutMs?: number;
  /** Connections in this process's pool. */
  max?: number;
  /**
   * 'transaction' when the URL goes through a transaction-mode pooler. Session state set
   * on one statement isn't guaranteed to apply to the next there, so nothing is SET per
   * session: the timeouts come from the database role (applyRoleTimeouts, at release).
   */
  pooler?: 'none' | 'transaction';
}

export function createPool(connectionString: string, timeouts: PoolTimeouts = {}): Db {
  const needsTls = /sslmode=require|neon\.tech|render\.com/.test(connectionString);
  // Server-side timeouts are set with SET after connecting, not as startup parameters:
  // PgBouncer-style poolers refuse startup parameters they don't track, so passing them
  // there would make every connection fail. onConnect runs, and is awaited, before the
  // pool hands the connection out, so no query can overlap it.
  const statementMs = Math.trunc(timeouts.statementTimeoutMs ?? 5_000);
  const idleInTxMs = Math.trunc(timeouts.idleInTransactionTimeoutMs ?? 10_000);
  const onConnect =
    timeouts.pooler === 'transaction'
      ? undefined
      : async (client: pg.ClientBase) => {
          await client.query(`SET statement_timeout = ${statementMs}; SET idle_in_transaction_session_timeout = ${idleInTxMs}`);
        };
  return new pg.Pool({
    connectionString,
    max: timeouts.max ?? 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: timeouts.connectTimeoutMs ?? 5_000,
    ssl: needsTls ? { rejectUnauthorized: true } : undefined,
    onConnect,
  });
}

/**
 * Make the timeouts the default for the role this pool connects as. Behind a transaction
 * pooler every server connection the pooler opens for that role starts with them, which
 * per-session SET can't guarantee. Idempotent; run at release time.
 */
export async function applyRoleTimeouts(
  db: Db,
  timeouts: { statementTimeoutMs: number; idleInTransactionTimeoutMs: number },
): Promise<void> {
  const statementMs = Math.trunc(timeouts.statementTimeoutMs);
  const idleInTxMs = Math.trunc(timeouts.idleInTransactionTimeoutMs);
  await db.query(`ALTER ROLE CURRENT_USER SET statement_timeout = ${statementMs}`);
  await db.query(`ALTER ROLE CURRENT_USER SET idle_in_transaction_session_timeout = ${idleInTxMs}`);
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
