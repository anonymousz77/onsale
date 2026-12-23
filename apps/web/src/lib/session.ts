/**
 * This tab's tokens for the shop (queue token and access pass). The place in line belongs
 * to the user (see auth.ts), so every tab that joins gets the same one; sessionStorage just
 * keeps each tab's copy of the tokens to itself.
 */
export interface BuyerSession {
  eventId: string;
  /** Signed by the server: proves this tab's place in line. */
  queueToken: string;
  accessToken?: string;
  accessExpiresAt?: number;
}

const KEY = 'onsale.session';

export function loadSession(eventId: string): BuyerSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const s = JSON.parse(raw) as BuyerSession;
    // Sessions saved before queue tokens existed have no token; treat them as absent.
    return s.eventId === eventId && typeof s.queueToken === 'string' ? s : null;
  } catch {
    return null;
  }
}

export function saveSession(s: BuyerSession): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode); the session lives in memory for this page */
  }
}

/** Forget this tab's shop tokens, whatever event they were for, and return them. */
export function takeSession(): BuyerSession | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    sessionStorage.removeItem(KEY);
    return raw ? (JSON.parse(raw) as BuyerSession) : null;
  } catch {
    return null;
  }
}

export function clearAccess(eventId: string): void {
  const s = loadSession(eventId);
  if (s) saveSession({ eventId: s.eventId, queueToken: s.queueToken });
}
