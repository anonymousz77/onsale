import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { UserTokens } from '../src/auth/tokens.js';
import { buildApp } from '../src/buildApp.js';
import { reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  ctx = await setup();
  app = await buildApp(ctx.services);
});
afterAll(async () => {
  await app.close();
  await ctx.close();
});
beforeEach(() => reset(ctx));

const email = () => `buyer_${randomUUID().slice(0, 8)}@example.com`;
/** Each call comes from its own address unless a test pins one, so per-IP limits don't leak between tests. */
const post = (
  url: string,
  payload: object = {},
  ip = `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
) => app.inject({ method: 'POST', url, payload, remoteAddress: ip });
const me = (token: string) => app.inject({ method: 'GET', url: '/me', headers: { authorization: `Bearer ${token}` } });

describe('user tokens', () => {
  it('a forged, an expired or a wrong-kind token gets 401', async () => {
    const guest = (await post('/auth/guest')).json();
    expect((await me(guest.userAccessToken)).statusCode).toBe(200);

    const otherKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64');
    const forged = await new UserTokens(otherKey).issueAccess({ id: guest.user.id, guest: true, role: 'admin' });
    const expired = await new UserTokens(ctx.services.config.AUTH_SIGNING_KEY).issueAccess(
      { id: guest.user.id, guest: true, role: 'user' },
      -60,
    );
    for (const token of [forged.token, expired.token, guest.refreshToken, 'not-a-token']) {
      const res = await me(token);
      expect(res.statusCode).toBe(401);
      expect(res.json().error.code).toBe('auth_required');
    }
    expect((await app.inject({ method: 'GET', url: '/me' })).statusCode).toBe(401);
  });
});

describe('guests', () => {
  it('are created without touching Postgres', async () => {
    const before = await ctx.db.query('SELECT count(*)::int AS n FROM users');
    const res = await post('/auth/guest');
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({
      user: { id: expect.any(String), email: null, guest: true, role: 'user' },
      userAccessToken: expect.any(String),
      refreshToken: expect.any(String),
      accessExpiresAt: expect.any(Number),
    });
    expect((await ctx.db.query('SELECT count(*)::int AS n FROM users')).rows[0].n).toBe(before.rows[0].n);
  });

  it('refresh as many times as they like, from any number of tabs at once', async () => {
    const guest = (await post('/auth/guest')).json();
    const results = await Promise.all([1, 2, 3].map(() => post('/auth/refresh', { refreshToken: guest.refreshToken })));
    for (const r of results) {
      expect(r.statusCode).toBe(200);
      expect(r.json().user.id).toBe(guest.user.id);
    }
  });
});

describe('accounts', () => {
  it('sign up, sign in and refresh; a wrong password or a taken email is refused', async () => {
    const address = email();
    const signup = await post('/auth/signup', { email: `  ${address.toUpperCase()} `, password: 'correct horse' });
    expect(signup.statusCode).toBe(201);
    expect(signup.json().user).toMatchObject({ email: address, guest: false, role: 'user' });

    expect((await post('/auth/signup', { email: address, password: 'another one' })).json().error.code).toBe('email_taken');
    expect((await post('/auth/signin', { email: address, password: 'wrong password' })).statusCode).toBe(401);

    const signin = await post('/auth/signin', { email: address, password: 'correct horse' });
    expect(signin.statusCode).toBe(200);
    expect(signin.json().user.id).toBe(signup.json().user.id);

    const refreshed = await post('/auth/refresh', { refreshToken: signin.json().refreshToken });
    expect(refreshed.statusCode).toBe(200);
    expect((await me(refreshed.json().userAccessToken)).json()).toMatchObject({ email: address, guest: false });
  });

  it('rejects a short password and a malformed email', async () => {
    expect((await post('/auth/signup', { email: email(), password: 'short' })).statusCode).toBe(400);
    expect((await post('/auth/signup', { email: 'not-an-email', password: 'long enough' })).statusCode).toBe(400);
  });

  it('signing out everywhere kills every refresh token', async () => {
    const s = (await post('/auth/signup', { email: email(), password: 'correct horse' })).json();
    const out = await app.inject({
      method: 'POST',
      url: '/auth/signout-everywhere',
      headers: { authorization: `Bearer ${s.userAccessToken}` },
    });
    expect(out.statusCode).toBe(204);
    const res = await post('/auth/refresh', { refreshToken: s.refreshToken });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('invalid_refresh_token');
  });

  it('a guest upgrades in place: same user id', async () => {
    const guest = (await post('/auth/guest')).json();
    const res = await post('/auth/signup', { email: email(), password: 'correct horse', guestToken: guest.refreshToken });
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ id: guest.user.id, guest: false });
    // A second upgrade of the same guest is refused.
    const again = await post('/auth/signup', { email: email(), password: 'correct horse', guestToken: guest.refreshToken });
    expect(again.json().error.code).toBe('already_upgraded');
  });

  it('an invalid guest token on signup gets 401 and creates nothing', async () => {
    const address = email();
    const res = await post('/auth/signup', { email: address, password: 'correct horse', guestToken: 'garbage' });
    expect(res.statusCode).toBe(401);
    expect(res.json().error.code).toBe('invalid_guest_token');
    expect((await ctx.db.query('SELECT 1 FROM users WHERE email = $1', [address])).rowCount).toBe(0);
  });

  it('five failed sign-ins from one IP lock that IP out for the email, but not another IP', async () => {
    const address = email();
    await post('/auth/signup', { email: address, password: 'correct horse' });
    for (let i = 0; i < 5; i++) await post('/auth/signin', { email: address, password: 'wrong password' }, '10.0.0.7');
    const locked = await post('/auth/signin', { email: address, password: 'correct horse' }, '10.0.0.7');
    expect(locked.statusCode).toBe(429);
    expect(locked.json().error.code).toBe('too_many_attempts');
    expect((await post('/auth/signin', { email: address, password: 'correct horse' }, '10.0.0.8')).statusCode).toBe(200);
  });
});

describe('auth metrics', () => {
  it('counts guests, sign-ins and refreshes by outcome', async () => {
    const value = async (labels: string) => {
      const text = (await app.inject({ url: '/metrics' })).body;
      const line = text.split('\n').find((l) => l.startsWith(`onsale_auth_total{${labels}}`));
      return line ? Number(line.split(' ').pop()) : 0;
    };
    const guestsBefore = await value('action="guest",result="ok"');
    const rejectedBefore = await value('action="signin",result="rejected"');
    expect((await post('/auth/guest')).statusCode).toBe(201);
    expect((await post('/auth/signin', { email: 'nobody@example.com', password: 'wrong password' })).statusCode).toBe(401);
    expect(await value('action="guest",result="ok"')).toBe(guestsBefore + 1);
    expect(await value('action="signin",result="rejected"')).toBe(rejectedBefore + 1);
  });
});
