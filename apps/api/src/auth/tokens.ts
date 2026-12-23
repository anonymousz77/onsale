import { createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';
import { jwtVerify, SignJWT } from 'jose';
import { AppError } from '../lib/errors.js';

export const ACCESS_TTL_SEC = 15 * 60;
export const REFRESH_TTL_SEC = 30 * 24 * 60 * 60;
const ISSUER = 'onsale';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Role = 'user' | 'admin';

/** Who is calling, from a user access token. `role` is for display; admin checks read Postgres. */
export interface UserClaims {
  id: string;
  guest: boolean;
  role: Role;
}

export interface RefreshClaims {
  id: string;
  guest: boolean;
  /** The account's token_version when issued; absent for guests. */
  ver?: number;
}

/**
 * User tokens (docs/design/accounts.md, section 3.5): EdDSA JWTs with their own key and
 * audiences, so one can never stand in for a queue token, an access pass or another kind.
 */
export class UserTokens {
  private readonly privateKey: KeyObject;
  private readonly publicKey: KeyObject;

  constructor(pkcs8Base64: string) {
    this.privateKey = createPrivateKey({ key: Buffer.from(pkcs8Base64, 'base64'), format: 'der', type: 'pkcs8' });
    this.publicKey = createPublicKey(this.privateKey);
  }

  async issueAccess(u: UserClaims, ttlSec = ACCESS_TTL_SEC): Promise<{ token: string; expiresAt: number }> {
    const exp = Math.floor(Date.now() / 1000) + ttlSec;
    const token = await this.sign({ guest: u.guest, role: u.role }, u.id, 'onsale:user', exp);
    return { token, expiresAt: exp * 1000 };
  }

  async issueRefresh(r: RefreshClaims, ttlSec = REFRESH_TTL_SEC): Promise<string> {
    const claims = r.ver === undefined ? { guest: r.guest } : { guest: r.guest, ver: r.ver };
    return this.sign(claims, r.id, 'onsale:refresh', Math.floor(Date.now() / 1000) + ttlSec);
  }

  async verifyAccess(token: string): Promise<UserClaims> {
    const p = await this.verify(
      token,
      'onsale:user',
      () => new AppError(401, 'auth_required', 'Sign in or continue as a guest.'),
    );
    if (p.role !== 'user' && p.role !== 'admin') throw new AppError(401, 'auth_required', 'Sign in or continue as a guest.');
    return { id: p.sub, guest: p.guest, role: p.role };
  }

  /** @param code the error code for a bad token: refresh calls and guest upgrades name it differently. */
  async verifyRefresh(token: string, code = 'invalid_refresh_token'): Promise<RefreshClaims> {
    const p = await this.verify(token, 'onsale:refresh', () => new AppError(401, code, 'That session is no longer valid.'));
    return typeof p.ver === 'number' ? { id: p.sub, guest: p.guest, ver: p.ver } : { id: p.sub, guest: p.guest };
  }

  private sign(claims: Record<string, unknown>, sub: string, audience: string, exp: number): Promise<string> {
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer(ISSUER)
      .setAudience(audience)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(this.privateKey);
  }

  private async verify(token: string, audience: string, fail: () => AppError) {
    try {
      const { payload } = await jwtVerify(token, this.publicKey, { algorithms: ['EdDSA'], issuer: ISSUER, audience });
      if (typeof payload.sub !== 'string' || !UUID.test(payload.sub) || typeof payload.guest !== 'boolean') throw fail();
      return payload as typeof payload & { sub: string; guest: boolean; role?: unknown; ver?: unknown };
    } catch {
      throw fail();
    }
  }
}
