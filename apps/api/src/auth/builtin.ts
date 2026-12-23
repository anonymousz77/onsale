import { createHash, randomUUID } from 'node:crypto';
import { withTx, type Db } from '../db/pool.js';
import { AppError, isUniqueViolation } from '../lib/errors.js';
import type { Redis } from '../lib/redis.js';
import { MAX_SEATS_PER_PERSON } from '../checkout/limits.js';
import { hashPassword, verifyPassword } from './passwords.js';
import type { AuthProvider, Session, User } from './provider.js';
import type { Role, UserClaims, UserTokens } from './tokens.js';

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60_000;

interface UserRow {
  id: string;
  email: string | null;
  role: Role;
  token_version: number;
}

/**
 * Accounts kept in our own Postgres (docs/design/accounts.md). Guests cost nothing until
 * they buy: they are two signed tokens around a random uuid.
 */
export class BuiltinAuth implements AuthProvider {
  constructor(private readonly deps: { db: Db; redis: Redis; tokens: UserTokens }) {}

  async guest(): Promise<Session> {
    return this.session({ id: randomUUID(), email: null, role: 'user', token_version: 0 });
  }

  async signup(email: string, password: string, guestToken?: string): Promise<Session> {
    const guestId = guestToken ? await this.guestId(guestToken) : undefined;
    const hash = await hashPassword(password);
    try {
      const { rows } = await this.deps.db.query<UserRow>(
        guestId
          ? // The guest keeps their id, so their orders and place in line come along.
            `INSERT INTO users (id, email, password_hash) VALUES ($3, $1, $2)
             ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, password_hash = EXCLUDED.password_hash
              WHERE users.email IS NULL
             RETURNING id, email, role, token_version`
          : `INSERT INTO users (id, email, password_hash) VALUES (gen_random_uuid(), $1, $2)
             RETURNING id, email, role, token_version`,
        guestId ? [email, hash, guestId] : [email, hash],
      );
      if (!rows[0]) throw new AppError(409, 'already_upgraded', 'This guest already has an account. Sign in instead.');
      return this.session(rows[0]);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'email_taken', 'That email already has an account. Sign in instead.');
      throw err;
    }
  }

  async signin(email: string, password: string, ip: string, guestToken?: string): Promise<Session> {
    const failures = `authfail:{${createHash('sha256').update(email).digest('hex')}}:${ip}`;
    if (Number(await this.deps.redis.get(failures)) >= MAX_FAILURES) {
      throw new AppError(429, 'too_many_attempts', 'Too many failed sign-ins. Try again in 15 minutes.');
    }
    const { rows } = await this.deps.db.query<UserRow & { password_hash: string }>(
      'SELECT id, email, role, token_version, password_hash FROM users WHERE lower(email) = $1',
      [email],
    );
    const row = rows[0];
    if (!row || !(await verifyPassword(password, row.password_hash))) {
      await this.deps.redis.multi().incr(failures).pexpire(failures, FAILURE_WINDOW_MS).exec();
      throw new AppError(401, 'invalid_credentials', 'That email and password don’t match.');
    }
    await this.deps.redis.del(failures);
    const guestId = guestToken ? await this.guestId(guestToken).catch(() => undefined) : undefined;
    if (guestId && guestId !== row.id) await this.absorbGuest(guestId, row.id);
    return this.session(row);
  }

  async refresh(refreshToken: string): Promise<Session> {
    const claims = await this.deps.tokens.verifyRefresh(refreshToken);
    const { rows } = await this.deps.db.query<UserRow>('SELECT id, email, role, token_version FROM users WHERE id = $1', [
      claims.id,
    ]);
    const row = rows[0];
    if (claims.guest) {
      // A guest who has since become an account must sign in; their guest token is spent.
      if (row?.email) throw new AppError(401, 'invalid_refresh_token', 'That session is no longer valid.');
      return this.session({ id: claims.id, email: null, role: 'user', token_version: 0 });
    }
    if (!row?.email || row.token_version !== claims.ver) {
      throw new AppError(401, 'invalid_refresh_token', 'That session is no longer valid.');
    }
    return this.session(row);
  }

  async signoutEverywhere(userId: string): Promise<void> {
    await this.deps.db.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1 AND email IS NOT NULL', [userId]);
  }

  verifyAccess(userAccessToken: string): Promise<UserClaims> {
    return this.deps.tokens.verifyAccess(userAccessToken);
  }

  async user(claims: UserClaims): Promise<User> {
    if (claims.guest) return { id: claims.id, email: null, guest: true, role: 'user' };
    const { rows } = await this.deps.db.query<UserRow>('SELECT id, email, role, token_version FROM users WHERE id = $1', [
      claims.id,
    ]);
    if (!rows[0]?.email) throw new AppError(401, 'auth_required', 'Sign in or continue as a guest.');
    return toUser(rows[0]);
  }

  async checkAdmin(userId: string, password: string | undefined): Promise<boolean> {
    const { rows } = await this.deps.db.query<{ role: string; password_hash: string | null }>(
      'SELECT role, password_hash FROM users WHERE id = $1',
      [userId],
    );
    const row = rows[0];
    if (!row || row.role !== 'admin' || !row.password_hash) return false;
    if (!password) throw new AppError(401, 'password_required', 'Enter your password to do this.');
    if (!(await verifyPassword(password, row.password_hash))) {
      throw new AppError(403, 'invalid_credentials', 'That password is not right.');
    }
    return true;
  }

  private async guestId(guestToken: string): Promise<string> {
    const claims = await this.deps.tokens.verifyRefresh(guestToken, 'invalid_guest_token');
    if (!claims.guest) throw new AppError(401, 'invalid_guest_token', 'That is not a guest session.');
    return claims.id;
  }

  /** A guest signing in to an existing account: their orders move to it. */
  private async absorbGuest(guestId: string, accountId: string): Promise<void> {
    await withTx(this.deps.db, async (tx) => {
      const { rows } = await tx.query('SELECT 1 FROM users WHERE id = $1 AND email IS NULL FOR UPDATE', [guestId]);
      if (!rows[0]) return; // never bought anything, or already an account: nothing to move
      await tx.query('UPDATE orders SET user_id = $2 WHERE user_id = $1', [guestId, accountId]);
      // The cap holds after a merge; at worst the merged count is generous.
      await tx.query(
        `INSERT INTO event_purchase_totals (event_id, user_id, seats)
         SELECT event_id, $2, seats FROM event_purchase_totals WHERE user_id = $1
         ON CONFLICT (event_id, user_id) DO UPDATE SET seats = LEAST($3, event_purchase_totals.seats + EXCLUDED.seats)`,
        [guestId, accountId, MAX_SEATS_PER_PERSON],
      );
      await tx.query('DELETE FROM event_purchase_totals WHERE user_id = $1', [guestId]);
      await tx.query('DELETE FROM users WHERE id = $1', [guestId]);
    });
  }

  private async session(row: UserRow): Promise<Session> {
    const user = toUser(row);
    const access = await this.deps.tokens.issueAccess({ id: user.id, guest: user.guest, role: user.role });
    const refreshToken = await this.deps.tokens.issueRefresh(
      user.guest ? { id: user.id, guest: true } : { id: user.id, guest: false, ver: row.token_version },
    );
    return { user, userAccessToken: access.token, accessExpiresAt: access.expiresAt, refreshToken };
  }
}

const toUser = (r: UserRow): User => ({ id: r.id, email: r.email, guest: r.email === null, role: r.role });
