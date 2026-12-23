import { SignJWT, jwtVerify } from 'jose';
import { AppError } from '../lib/errors.js';

/** A queue token outlives any realistic wait; the waiting-room entry itself expires sooner. */
const QUEUE_TOKEN_TTL_SEC = 12 * 3600;
/** Long enough to come back to the confirmation page before the event. */
const ORDER_TOKEN_TTL = '30d';

/**
 * v2 since accounts: the session is the user id (a uuid). Tokens from before carry a random
 * session id and are refused, so nobody shops under an identity that no longer exists.
 */
const QUEUE_AUDIENCE = 'onsale:queue:v2';
const SHOP_AUDIENCE = 'onsale:shop:v2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AccessClaims {
  /** The user id. */
  session: string;
  eventId: string;
}

/**
 * Short-lived signed pass handed to a session once it leaves the waiting room.
 * Protected routes verify the signature statelessly (cheap) and then confirm the
 * session is still in the active set (so admins can revoke and windows expire).
 */
export class AccessTokens {
  private readonly key: Uint8Array;

  constructor(secret: string) {
    this.key = new TextEncoder().encode(secret);
  }

  async issue(claims: AccessClaims, expiresAtMs: number): Promise<string> {
    return new SignJWT({ evt: claims.eventId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.session)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAtMs / 1000))
      .setAudience(SHOP_AUDIENCE)
      .sign(this.key);
  }

  /**
   * A place in line. The server picks the session id and signs it, so the id is never
   * chosen by a client and never travels in a URL (where it would land in logs).
   * A different audience from the access pass, so one can't stand in for the other.
   */
  async issueQueue(claims: AccessClaims, ttlSec = QUEUE_TOKEN_TTL_SEC): Promise<string> {
    return new SignJWT({ evt: claims.eventId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.session)
      .setIssuedAt()
      .setExpirationTime(`${ttlSec}s`)
      .setAudience(QUEUE_AUDIENCE)
      .sign(this.key);
  }

  async verifyQueue(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: QUEUE_AUDIENCE, algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || !UUID.test(payload.sub) || typeof payload.evt !== 'string') {
        throw new Error('malformed claims');
      }
      return { session: payload.sub, eventId: payload.evt };
    } catch {
      throw new AppError(401, 'invalid_queue_token', 'Your place in line could not be verified. Please join the queue again.');
    }
  }

  /**
   * Lets the buyer read one order (and its tickets) later, from any device the token is on.
   * Its own audience and `kind`, so it is never accepted as an access pass or a queue token.
   */
  async issueOrder(orderId: string): Promise<string> {
    return new SignJWT({ kind: 'order' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(orderId)
      .setIssuedAt()
      .setExpirationTime(ORDER_TOKEN_TTL)
      .setAudience('onsale:order')
      .sign(this.key);
  }

  /** The order id the token was issued for. */
  async verifyOrder(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: 'onsale:order', algorithms: ['HS256'] });
      if (payload.kind !== 'order' || typeof payload.sub !== 'string') throw new Error('malformed claims');
      return payload.sub;
    } catch {
      throw new AppError(401, 'invalid_order_token', 'This order link is invalid or has expired.');
    }
  }

  async verify(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, { audience: SHOP_AUDIENCE, algorithms: ['HS256'] });
      if (typeof payload.sub !== 'string' || !UUID.test(payload.sub) || typeof payload.evt !== 'string') {
        throw new Error('malformed claims');
      }
      return { session: payload.sub, eventId: payload.evt };
    } catch {
      throw new AppError(401, 'invalid_access_token', 'Your access pass is invalid or has expired. Please rejoin the queue.');
    }
  }
}
