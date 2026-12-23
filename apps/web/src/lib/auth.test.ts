import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import { ensureUser, loadAuth, withUser } from './auth';

const session = (n: number, guest = true) => ({
  user: { id: `user-${n}`, email: guest ? null : 'a@example.com', guest, role: 'user' },
  userAccessToken: `access-${n}`,
  accessExpiresAt: Date.now() + 15 * 60_000,
  refreshToken: `refresh-${n}`,
});
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

let fetchMock: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
beforeEach(() => {
  localStorage.clear();
  fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('auth store', () => {
  it('creates a guest the first time and reuses it after', async () => {
    fetchMock.mockResolvedValueOnce(json(201, session(1)));
    expect((await ensureUser()).user.id).toBe('user-1');
    expect((await ensureUser()).user.id).toBe('user-1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toMatch(/\/auth\/guest$/);
    expect(loadAuth()?.refreshToken).toBe('refresh-1');
  });

  it('refreshes once and retries when a call says auth_required', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify(session(1)));
    fetchMock.mockResolvedValueOnce(json(200, session(2))); // the refresh
    const call = vi
      .fn<(token: string) => Promise<string>>()
      .mockRejectedValueOnce(new ApiError(401, 'auth_required', 'Sign in'))
      .mockImplementation(async (token) => `ok with ${token}`);
    expect(await withUser(call)).toBe('ok with access-2');
    expect(fetchMock.mock.calls[0]![0]).toMatch(/\/auth\/refresh$/);
  });

  it('keeps the credentials when a refresh fails for a reason other than a rejected token', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify({ ...session(1), accessExpiresAt: Date.now() - 1000 }));
    fetchMock.mockResolvedValueOnce(json(503, { error: { code: 'unavailable', message: 'down' } }));
    await expect(withUser(async () => 'never')).rejects.toBeInstanceOf(ApiError);
    expect(loadAuth()?.refreshToken).toBe('refresh-1');
  });

  it('starts a new guest when a guest refresh token is rejected', async () => {
    localStorage.setItem('onsale.auth', JSON.stringify({ ...session(1), accessExpiresAt: Date.now() - 1000 }));
    fetchMock
      .mockResolvedValueOnce(json(401, { error: { code: 'invalid_refresh_token', message: 'no' } }))
      .mockResolvedValueOnce(json(201, session(3)));
    expect(await withUser(async (t) => t)).toBe('access-3');
  });
});
