import { useSyncExternalStore } from 'react';
import { api, ApiError, type AuthSession } from './api';
import { takeSession } from './session';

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

/**
 * Give up this tab's place in the store: it belongs to the user it was joined as, so a
 * different user has to join again (docs/design/accounts.md, section 4).
 */
function leaveShop(): void {
  const shop = takeSession();
  if (shop?.accessToken) void api.leave(shop.eventId, shop.accessToken).catch(() => undefined);
}

/** Start using a session from sign-in or sign-up. Signing up keeps the guest's id, and its place. */
export function adopt(next: AuthSession): void {
  const before = current();
  if (before && before.user.id !== next.user.id) leaveShop();
  saveAuth(next);
}

export function signOut(): void {
  leaveShop();
  clearAuth();
}

let seenRaw: string | null | undefined;
let seen: AuthSession | null = null;
function snapshot(): AuthSession | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return inMemory;
  }
  if (raw === null) return inMemory;
  if (raw !== seenRaw) {
    seenRaw = raw;
    seen = loadAuth();
  }
  return seen;
}
function subscribe(onChange: () => void): () => void {
  window.addEventListener('onsale-auth', onChange);
  window.addEventListener('storage', onChange); // another tab signed in or out
  return () => {
    window.removeEventListener('onsale-auth', onChange);
    window.removeEventListener('storage', onChange);
  };
}

/** The current session, kept up to date across this tab and others. Null before anyone joins. */
export const useAuth = (): AuthSession | null => useSyncExternalStore(subscribe, snapshot);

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
