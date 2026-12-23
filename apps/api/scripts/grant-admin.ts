/**
 * Make an account an admin: npm run grant-admin -w apps/api -- <user-id>
 * Sign in, copy your user id from the account menu (or GET /me), then run this against the
 * direct (unpooled) connection. It refuses guests and unknown ids.
 */
import { loadConfig } from '../src/config.js';
import { createPool } from '../src/db/pool.js';
import { grantAdmin } from '../src/auth/grantAdmin.js';

const userId = process.argv[2];
if (!userId) {
  console.error('Usage: npm run grant-admin -w apps/api -- <user-id>');
  process.exit(2);
}
const config = loadConfig();
const db = createPool(process.env.DATABASE_URL_UNPOOLED || config.DATABASE_URL);
try {
  const { email } = await grantAdmin(db, userId);
  console.log(`${email} is now an admin.`);
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
