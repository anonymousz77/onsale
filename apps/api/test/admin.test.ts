import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/buildApp.js';
import { grantAdmin } from '../src/auth/grantAdmin.js';
import { reset, setup, type TestContext } from './helpers.js';

const ADMIN_TOKEN = 'ops-token-for-tests-only-0123456789';
let ctx: TestContext;
let app: FastifyInstance;

beforeAll(async () => {
  // Not the demo: reset and the simulator are for admins only.
  ctx = await setup({ DEMO_MODE: 'false', ADMIN_TOKEN, SIMULATOR_COOLDOWN_SEC: '0', SIMULATOR_RUNS_PER_DAY: '0' });
  app = await buildApp(ctx.services);
});
afterAll(async () => {
  ctx.services.simulator.stop();
  await app.close();
  await ctx.close();
});
beforeEach(async () => {
  ctx.services.simulator.stop();
  await reset(ctx);
});

const ip = () => `10.3.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function account(email: string, password = 'admin passphrase 1') {
  const res = await app.inject({ method: 'POST', url: '/auth/signup', remoteAddress: ip(), payload: { email, password } });
  expect(res.statusCode).toBe(201);
  const s = res.json();
  return { id: s.user.id as string, token: s.userAccessToken as string, password };
}
const resetAs = (token: string | undefined, payload: object = {}) =>
  app.inject({
    method: 'POST',
    url: `/events/${ctx.eventId}/reset`,
    remoteAddress: ip(),
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload,
  });
const simulateAs = (token: string | undefined, payload: object = {}) =>
  app.inject({
    method: 'POST',
    url: `/events/${ctx.eventId}/simulate`,
    remoteAddress: ip(),
    headers: token ? { authorization: `Bearer ${token}` } : {},
    payload: { bots: 3, ...payload },
  });

describe('admin role', () => {
  it('a signed-in user who is not an admin gets 403 on reset and the simulator', async () => {
    const u = await account(`user-${Date.now()}@example.com`);
    const r = await resetAs(u.token, { password: u.password });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe('admin_required');
    expect((await simulateAs(u.token, { password: u.password })).statusCode).toBe(403);
  });

  it('an admin resets and starts the simulator outside the demo, with their password', async () => {
    const a = await account(`admin-${Date.now()}@example.com`);
    await grantAdmin(ctx.db, a.id);
    expect((await resetAs(a.token, { password: a.password })).statusCode).toBe(200);
    const sim = await simulateAs(a.token, { password: a.password });
    expect(sim.statusCode).toBe(200);
    expect(sim.json().spawned).toBeGreaterThan(0);
  });

  it('a stolen admin token alone is not enough: the password is asked for, and a wrong one refused', async () => {
    const a = await account(`admin2-${Date.now()}@example.com`);
    await grantAdmin(ctx.db, a.id);
    const none = await resetAs(a.token);
    expect(none.statusCode).toBe(401);
    expect(none.json().error.code).toBe('password_required');
    const wrong = await resetAs(a.token, { password: 'not the password' });
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json().error.code).toBe('invalid_credentials');
  });

  it('the role is read from Postgres on every call, so removing it takes effect at once', async () => {
    const a = await account(`admin3-${Date.now()}@example.com`);
    await grantAdmin(ctx.db, a.id);
    await ctx.db.query(`UPDATE users SET role = 'user' WHERE id = $1`, [a.id]);
    expect((await resetAs(a.token, { password: a.password })).statusCode).toBe(403);
  });

  it('ADMIN_TOKEN still works for scripts, now also for the simulator', async () => {
    expect((await resetAs(ADMIN_TOKEN)).statusCode).toBe(200);
    expect((await simulateAs(ADMIN_TOKEN)).statusCode).toBe(200);
  });

  it('nobody else may reset or simulate outside the demo', async () => {
    expect((await resetAs(undefined)).statusCode).toBe(403);
    expect((await simulateAs(undefined)).statusCode).toBe(403);
  });

  it('the role is granted by user id, and never to a guest or an unknown id', async () => {
    const guest = (await app.inject({ method: 'POST', url: '/auth/guest', remoteAddress: ip() })).json();
    await ctx.db.query('INSERT INTO users (id) VALUES ($1)', [guest.user.id]);
    await expect(grantAdmin(ctx.db, guest.user.id)).rejects.toThrow(/guest/);
    await expect(grantAdmin(ctx.db, '00000000-0000-4000-8000-000000000000')).rejects.toThrow(/No account/);
    await expect(grantAdmin(ctx.db, 'not-a-uuid')).rejects.toThrow(/user id/);
  });
});
