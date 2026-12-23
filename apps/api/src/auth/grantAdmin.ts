import type { Db } from '../db/pool.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Make an account an admin, by user id (docs/design/accounts.md, section 6). Not by email:
 * emails are never verified, so whoever registered an address first would be promoted.
 */
export async function grantAdmin(db: Pick<Db, 'query'>, userId: string): Promise<{ email: string }> {
  if (!UUID.test(userId)) throw new Error(`"${userId}" is not a user id. Copy it from the account menu (GET /me).`);
  const { rows } = await db.query<{ email: string | null }>('SELECT email FROM users WHERE id = $1', [userId]);
  if (!rows[0]) throw new Error(`No account has the id ${userId}.`);
  if (!rows[0].email) throw new Error(`${userId} is a guest. Only an account with an email can be an admin.`);
  await db.query(`UPDATE users SET role = 'admin' WHERE id = $1`, [userId]);
  return { email: rows[0].email };
}
