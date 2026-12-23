import { createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto';

/** What a ticket code proves: ticket, order, seat and event. */
export interface TicketPayload {
  v: 1;
  t: string;
  o: string;
  s: string;
  e: string;
}

/**
 * Ticket codes: base64url(JSON payload) + "." + base64url(Ed25519 signature). The
 * signature verifies offline with the public key; single use is enforced in Postgres.
 * Ed25519 keeps the code short enough for a small QR code.
 */
export class TicketCodes {
  private readonly privateKey: KeyObject;
  readonly publicKey: KeyObject;

  /** @param pkcs8Base64 an Ed25519 private key, PKCS8 DER, base64 (TICKET_SIGNING_KEY). */
  constructor(pkcs8Base64: string) {
    this.privateKey = createPrivateKey({ key: Buffer.from(pkcs8Base64, 'base64'), format: 'der', type: 'pkcs8' });
    if (this.privateKey.asymmetricKeyType !== 'ed25519') throw new Error('TICKET_SIGNING_KEY must be an Ed25519 private key');
    this.publicKey = createPublicKey(this.privateKey);
  }

  sign(p: Omit<TicketPayload, 'v'>): string {
    const body = Buffer.from(JSON.stringify({ v: 1, t: p.t, o: p.o, s: p.s, e: p.e })).toString('base64url');
    return `${body}.${sign(null, Buffer.from(body), this.privateKey).toString('base64url')}`;
  }

  /** The payload if the code is genuine, otherwise null. */
  verify(code: string): TicketPayload | null {
    const [body, signature, extra] = code.split('.');
    if (!body || !signature || extra !== undefined) return null;
    try {
      if (!verify(null, Buffer.from(body), this.publicKey, Buffer.from(signature, 'base64url'))) return null;
      const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TicketPayload;
      return p.v === 1 && [p.t, p.o, p.s, p.e].every((x) => typeof x === 'string') ? p : null;
    } catch {
      return null;
    }
  }
}
