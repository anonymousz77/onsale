import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WaitingRoom } from '../src/queue/waitingRoom.js';
import { reset, setup, type TestContext } from './helpers.js';

let ctx: TestContext;
let room: WaitingRoom;

beforeAll(async () => {
  ctx = await setup();
});
afterAll(() => ctx.close());
beforeEach(async () => {
  await reset(ctx);
  room = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 25, accessWindowSec: 60 });
});

describe('request-driven admission', () => {
  it('50 concurrent polls within one tick admit exactly one batch', async () => {
    const t0 = Date.now();
    for (let i = 0; i < 100; i++) await room.join(ctx.eventId, `session_tick_${String(i).padStart(4, '0')}`, t0 + i);
    const polls = await Promise.all(Array.from({ length: 50 }, (_, i) => room.admit(ctx.eventId, t0 + 200 + i * 10)));
    expect(polls.flat()).toHaveLength(10); // 10/sec × one 1 s tick
    expect(polls.filter((p) => p.length > 0)).toHaveLength(1);
    // The next tick admits the next batch, in order.
    expect(await room.admit(ctx.eventId, t0 + 1200)).toHaveLength(10);
  });

  it('after a quiet spell it catches up at most 5 s worth of buyers', async () => {
    const r = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 1000, accessWindowSec: 600 });
    const t0 = Date.now();
    for (let i = 0; i < 200; i++) await r.join(ctx.eventId, `session_gap_${String(i).padStart(5, '0')}`, t0 + i);
    expect(await r.admit(ctx.eventId, t0 + 300)).toHaveLength(10);
    expect(await r.admit(ctx.eventId, t0 + 300 + 60_000)).toHaveLength(50);
  });
});

describe('WaitingRoom', () => {
  it('admits strictly in join order', async () => {
    const t0 = Date.now();
    const sessions = Array.from({ length: 30 }, (_, i) => `session_fifo_${String(i).padStart(4, '0')}`);
    for (const [i, s] of sessions.entries()) await room.join(ctx.eventId, s, t0 + i);

    const first = await room.admit(ctx.eventId, t0 + 100);
    expect(first).toEqual(sessions.slice(0, 10));
    const second = await room.admit(ctx.eventId, t0 + 1100);
    expect(second).toEqual(sessions.slice(10, 20));
  });

  it('never exceeds the active-session cap, and reuses capacity as windows expire', async () => {
    const t0 = Date.now();
    for (let i = 0; i < 100; i++) await room.join(ctx.eventId, `session_cap_${String(i).padStart(4, '0')}`, t0);

    let admitted = 0;
    for (let tick = 0; tick < 10; tick++) admitted += (await room.admit(ctx.eventId, t0 + tick * 1000)).length;
    expect(admitted).toBe(25); // capped at maxActive despite 10 ticks × 10/sec

    // After the 60s access window lapses, capacity frees up again: the catch-up batch
    // (5 s × 10/sec) is cut to the 25 free slots.
    const later = await room.admit(ctx.eventId, t0 + 61_000);
    expect(later).toHaveLength(25);
  });

  it('join is idempotent: rejoining keeps your place', async () => {
    const t0 = Date.now();
    await room.join(ctx.eventId, 'session_a_000000000', t0);
    await room.join(ctx.eventId, 'session_b_000000000', t0 + 1);
    expect(await room.join(ctx.eventId, 'session_a_000000000', t0 + 5000)).toBe('waiting');
    const status = await room.status(ctx.eventId, 'session_a_000000000');
    expect(status).toMatchObject({ state: 'waiting', position: 1 });
  });

  it('reports position, ETA and admission', async () => {
    for (let i = 0; i < 25; i++) await room.join(ctx.eventId, `session_eta_${String(i).padStart(4, '0')}`, Date.now() + i);
    expect(await room.status(ctx.eventId, 'session_eta_0024')).toMatchObject({ state: 'waiting', position: 25, etaSeconds: 3 });
    await room.admit(ctx.eventId);
    expect(await room.status(ctx.eventId, 'session_eta_0000')).toMatchObject({ state: 'admitted' });
    expect(await room.status(ctx.eventId, 'never-joined-xxxxxx')).toEqual({ state: 'unknown' });
  });

  it('release with grace only ever shortens the window', async () => {
    await room.join(ctx.eventId, 'session_grace_00000');
    await room.admit(ctx.eventId);
    const now = Date.now();
    await room.release(ctx.eventId, 'session_grace_00000', 5, now);
    expect(await room.isActive(ctx.eventId, 'session_grace_00000', now + 4000)).toBe(true);
    expect(await room.isActive(ctx.eventId, 'session_grace_00000', now + 6000)).toBe(false);
  });
});

describe('ghosts and claim windows', () => {
  it('a buyer who leaves and rejoins gets the full shopping window again, not the claim window', async () => {
    const t0 = Date.now();
    const s = 'session_rejoin_0000';
    await room.join(ctx.eventId, s, t0);
    await room.admit(ctx.eventId, t0);
    expect(await room.status(ctx.eventId, s, t0)).toEqual({ state: 'admitted', expiresAt: t0 + 60_000 });

    // Leaves after buying: the pass stays valid for a 1 s grace period, then lapses.
    await room.release(ctx.eventId, s, 1, t0 + 1000);

    const t1 = t0 + 5000;
    expect(await room.join(ctx.eventId, s, t1)).toBe('joined'); // a lapsed pass is not "active"
    expect(await room.admit(ctx.eventId, t1)).toEqual([s]);
    expect(await room.status(ctx.eventId, s, t1)).toEqual({ state: 'admitted', expiresAt: t1 + 60_000 });
  });

  it('skips sessions that stopped polling instead of giving them a slot', async () => {
    const r = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 25, accessWindowSec: 60, heartbeatSec: 1 });
    const t0 = Date.now();
    await r.join(ctx.eventId, 'ghost_session_0000', t0);
    await r.join(ctx.eventId, 'alive_session_0000', t0 + 1);
    await new Promise((res) => setTimeout(res, 1100)); // both heartbeats lapse...
    await r.status(ctx.eventId, 'alive_session_0000'); // ...but only one is still polling
    expect(await r.admit(ctx.eventId)).toEqual(['alive_session_0000']);
    expect((await r.snapshot(ctx.eventId)).abandoned).toBe(1);
  });

  it('reclaims a slot if the admitted buyer never picks up their pass', async () => {
    const r = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 1, accessWindowSec: 600, claimWindowSec: 30 });
    const now = Date.now();
    await r.join(ctx.eventId, 'first_session_0000', now);
    await r.join(ctx.eventId, 'second_session_000', now + 1);
    expect(await r.admit(ctx.eventId, now)).toEqual(['first_session_0000']);
    // 'first' never polls; after the 30s claim window its slot goes to the next in line.
    await r.status(ctx.eventId, 'second_session_000'); // keep 'second' alive
    expect(await r.admit(ctx.eventId, now + 31_000)).toEqual(['second_session_000']);
  });

  it('claiming extends the window to the full access window', async () => {
    const now = Date.now();
    await room.join(ctx.eventId, 'claimer_session_00', now);
    await room.admit(ctx.eventId, now);
    const status = await room.status(ctx.eventId, 'claimer_session_00', now + 10);
    expect(status).toMatchObject({ state: 'admitted' });
    expect((status as { expiresAt: number }).expiresAt).toBe(now + 10 + 60_000);
  });
});

describe('ETA', () => {
  it('stretches the estimate when the store is full and admission has slowed', async () => {
    const r = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 10, accessWindowSec: 600 });
    const t0 = Date.now();
    for (let i = 0; i < 40; i++) await r.join(ctx.eventId, `session_eta_${String(i).padStart(5, '0')}`, t0 + i);
    expect(await r.admit(ctx.eventId, t0 + 100)).toHaveLength(10); // the store is now full
    for (let tick = 1; tick <= 5; tick++) await r.admit(ctx.eventId, t0 + 100 + tick * 1000); // nobody leaves

    const last = await r.status(ctx.eventId, 'session_eta_00039', t0 + 6000);
    expect(last).toMatchObject({ state: 'waiting', position: 30 });
    // At the configured 10/s this would say 3 s; nobody is getting in, so it must say far more.
    expect((last as { etaSeconds: number }).etaSeconds).toBeGreaterThan(30);
  });

  it('keeps the configured rate while the queue drains faster than people arrive', async () => {
    const r = new WaitingRoom(ctx.redis, { admitRatePerSec: 10, maxActive: 1000, accessWindowSec: 600 });
    const t0 = Date.now();
    for (let i = 0; i < 3; i++) await r.join(ctx.eventId, `session_few_${String(i).padStart(5, '0')}`, t0 + i);
    await r.admit(ctx.eventId, t0 + 100); // admits all 3 and empties the queue: not a capacity signal
    await r.join(ctx.eventId, 'session_late_00000', t0 + 200);
    await r.join(ctx.eventId, 'session_late_00001', t0 + 201);
    expect(await r.status(ctx.eventId, 'session_late_00001', t0 + 300)).toMatchObject({ position: 2, etaSeconds: 1 });
  });
});
