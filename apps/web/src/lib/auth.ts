import { api, ApiError, type AuthSession } from './api';

/**
 * Who this browser is (docs/design/accounts.md, section 7). localStorage, shared by every
 * tab, because one person has one place in line however many tabs they open.
 */
const KEY = 'onsale.auth';
/** Refresh a little before the access token runs out. */
const EARLY_MS = 30_000;

export function loadAuth(): AuthSession | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? 'null') as AuthSession | null;
    return parsed && typeof parsed.refreshToken === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

let inMemory: AuthSession | null = null;

export function saveAuth(s: AuthSession): void {
  inMemory = s;
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    window.dispatchEvent(new Event('onsale-auth'));
  } catch {
    /* storage unavailable: this page keeps the session in memory */
  }
}

export function clearAuth(): void {
  inMemory = null;
  try {
    localStorage.removeItem(KEY);
    window.dispatchEvent(new Event('onsale-auth'));
  } catch {
    /* nothing stored */
  }
}

const current = () => loadAuth() ?? inMemory;

/** The signed-in user, or a new guest. Joining stays one click. */
export async function ensureUser(): Promise<AuthSession> {
  const s = current();
  if (s) return s;
  const guest = await api.guest();
  saveAuth(guest);
  return guest;
}

/** Tabs take turns refreshing, and each re-reads storage after waiting its turn. */
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks ? (locks.request('onsale.refresh', fn) as Promise<T>) : fn();
}

async function refresh(stale: AuthSession): Promise<AuthSession> {
  return oneAtATime(async () => {
    const now = current();
    // Another tab refreshed while we waited.
    if (now && now.userAccessToken !== stale.userAccessToken && now.accessExpiresAt - EARLY_MS > Date.now()) return now;
    const from = now ?? stale;
    try {
      const fresh = await api.refresh(from.refreshToken);
      saveAuth(fresh);
      return fresh;
    } catch (err) {
      // Only a rejected token ends the session; a 429, a 5xx or no network keeps it.
      if (!(err instanceof ApiError) || err.status !== 401) throw err;
      if (from.user.guest) {
        const guest = await api.guest();
        saveAuth(guest);
        return guest;
      }
      clearAuth();
      throw err;
    }
  });
}

/** Call the API as the current user, refreshing once if the access token is stale or refused. */
export async function withUser<T>(call: (userAccessToken: string) => Promise<T>): Promise<T> {
  let s = await ensureUser();
  if (s.accessExpiresAt - EARLY_MS <= Date.now()) s = await refresh(s);
  try {
    return await call(s.userAccessToken);
  } catch (err) {
    if (!(err instanceof ApiError) || err.code !== 'auth_required') throw err;
    s = await refresh(s);
    return call(s.userAccessToken);
  }
}
