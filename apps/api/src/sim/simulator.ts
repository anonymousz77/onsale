import { randomUUID } from 'node:crypto';
import type { WaitingRoom } from '../queue/waitingRoom.js';
import { WaitingRoom as WR } from '../queue/waitingRoom.js';
import type { SeatHolds } from '../holds/seatHolds.js';
import type { EventsRepo, SeatRecord } from '../events/eventsRepo.js';
import type { SeatMapCache } from '../events/seatMapCache.js';
import { admitIfDue } from '../queue/admission.js';
import { checkout, type CheckoutDeps } from '../checkout/checkout.js';
import { keys, type Redis, evalScript } from '../lib/redis.js';

/** Delete the crowd marker only if it still belongs to this run (a reset may have replaced it). */
const RELEASE_CROWD_LUA = `
local v = redis.call('GET', KEYS[1])
if v and string.sub(v, 1, string.len(ARGV[1]) + 1) == ARGV[1] .. ' ' then return redis.call('DEL', KEYS[1]) end
return 0
`;

/** Safety net: the marker outlives the longest run (/simulate stops a run at 120 s). */
const CROWD_TTL_MS = 150_000;

interface Bot {
  session: string;
  eventId: string;
  runId: string;
  stage: 'queued' | 'shopping' | 'done';
  attempts: number;
  nextActionAt: number;
}

/**
 * Synthetic crowd for the public demo. Bots go through exactly the same code
 * paths as real buyers — queue, atomic holds, idempotent checkout — so a demo
 * visitor competes with real contention and can watch the numbers on /ops.
 *
 * (Load testing over HTTP is done separately with k6; see /load.)
 *
 * On serverless, a run lives in one function instance while requests (stats, resets,
 * new runs) land on others, so each run is also recorded in Redis: other instances read
 * it, and a reset anywhere deletes it, which stops the bots at their next step.
 */
export class CrowdSimulator {
  private bots: Bot[] = [];
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  static readonly MAX_BOTS = 3000;

  constructor(
    private readonly deps: CheckoutDeps & {
      redis: Redis;
      room: WaitingRoom;
      holds: SeatHolds;
      events: EventsRepo;
      seatMap: SeatMapCache;
    },
    private readonly log: { error: (o: object, msg: string) => void },
  ) {}

  get activeBots(): number {
    return this.bots.filter((b) => b.stage !== 'done').length;
  }

  async spawn(eventId: string, count: number): Promise<number> {
    if (await this.isSoldOut(eventId)) return 0;
    const room = Math.max(0, CrowdSimulator.MAX_BOTS - this.activeBots);
    const n = Math.min(count, room);
    if (n === 0) return 0;
    const now = Date.now();
    const runId = randomUUID();
    await this.deps.redis.set(keys.crowd(eventId), `${runId} ${n} ${n}`, 'PX', CROWD_TTL_MS);
    const created: Bot[] = [];
    for (let i = 0; i < n; i++) {
      created.push({ session: `bot_${WR.newSessionId()}`, eventId, runId, stage: 'queued', attempts: 0, nextActionAt: now });
    }
    for (const bot of created) await this.deps.room.join(eventId, bot.session, now + Math.random() * 50, 900);
    this.bots.push(...created);
    this.start();
    return n;
  }

  /**
   * Resolve once this event's bots are done, or after `maxMs`. A run that outlives its
   * limit is stopped: queued bots leave the line, shopping bots give back their seats and
   * slot. On Vercel this promise is what keeps the function (and the bot loop) alive.
   */
  async drain(eventId: string, maxMs: number): Promise<void> {
    const deadline = Date.now() + maxMs;
    const mine = () => this.bots.filter((b) => b.eventId === eventId && b.stage !== 'done');
    while (mine().length > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, Math.min(250, Math.max(1, deadline - Date.now()))));
    }
    const left = mine();
    if (left.length === 0) return;
    const queued = left.filter((b) => b.stage === 'queued').map((b) => b.session);
    const shopping = left.filter((b) => b.stage === 'shopping').map((b) => b.session);
    for (const b of left) b.stage = 'done';
    this.clear(eventId);
    await this.releaseCrowd(eventId, left[0]!.runId);
    await this.deps.room.abandon(eventId, queued);
    for (const session of shopping) {
      await this.deps.holds.release(eventId, session);
      await this.deps.room.release(eventId, session);
    }
  }

  /** Whether a crowd is running for this event on any instance. */
  async isRunning(eventId: string): Promise<boolean> {
    return (await this.deps.redis.exists(keys.crowd(eventId))) === 1;
  }

  /** Bots still active for this event, on whichever instance runs them. */
  async activeFor(eventId: string): Promise<number> {
    const mine = this.bots.filter((b) => b.eventId === eventId && b.stage !== 'done').length;
    if (mine > 0) return mine;
    const marker = await this.deps.redis.get(keys.crowd(eventId));
    return marker ? Number(marker.split(' ')[1]) || 0 : 0;
  }

  /** How many buyers the running crowd started with; 0 when none is running. */
  async runTotal(eventId: string): Promise<number> {
    const marker = await this.deps.redis.get(keys.crowd(eventId));
    return marker ? Number(marker.split(' ')[2] ?? marker.split(' ')[1]) || 0 : 0;
  }

  async isSoldOut(eventId: string): Promise<boolean> {
    const [{ seats }, sold] = await Promise.all([this.deps.events.seats(eventId), this.deps.holds.soldCount(eventId)]);
    return sold >= seats.length;
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  clear(eventId?: string): void {
    this.bots = eventId ? this.bots.filter((b) => b.eventId !== eventId) : [];
  }

  private start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.busy) return;
      this.busy = true;
      this.step()
        .catch((err) => this.log.error({ err }, 'simulator step failed'))
        .finally(() => (this.busy = false));
    }, 250);
  }

  private async step() {
    const now = Date.now();
    if (this.bots.length === 0) return this.stop();
    await this.dropResetRuns();
    const events = [...new Set(this.bots.filter((b) => b.stage === 'queued').map((b) => b.eventId))];
    // Like real buyers told "sold out", queued bots leave the line at once.
    for (const e of events) {
      if (!(await this.isSoldOut(e))) continue;
      const leaving = this.bots.filter((b) => b.eventId === e && b.stage === 'queued');
      await this.deps.room.abandon(
        e,
        leaving.map((b) => b.session),
      );
      for (const b of leaving) b.stage = 'done';
    }
    // Bots poll like real buyers, so they move the line too (request-driven admission).
    for (const e of events) await admitIfDue(this.deps, e, now);
    // One round trip per event tells every queued bot whether it has been admitted.
    const admitted = new Map(await Promise.all(events.map(async (e) => [e, await this.deps.room.activeSessions(e)] as const)));
    for (const bot of this.bots) {
      if (bot.stage === 'queued' && admitted.get(bot.eventId)?.has(bot.session)) {
        bot.stage = 'shopping';
        bot.nextActionAt = now + 800 + Math.random() * 2500; // "browsing the seat map"
      }
    }
    const due = this.bots.filter((b) => b.stage === 'shopping' && b.nextActionAt <= now).slice(0, 60);
    await Promise.all(due.map((b) => this.act(b, now)));
    const finished = this.bots.filter((b) => b.stage === 'done');
    this.bots = this.bots.filter((b) => b.stage !== 'done');
    await this.publishRuns(finished);
    if (this.bots.length === 0) this.stop();
  }

  /**
   * A run whose marker is gone (or replaced) was reset from somewhere: its queue entries,
   * holds and slots are already wiped, so its bots just stop, touching nothing.
   */
  private async dropResetRuns() {
    for (const [eventId, runId] of this.runs()) {
      const marker = await this.deps.redis.get(keys.crowd(eventId));
      if (marker?.startsWith(`${runId} `)) continue;
      for (const b of this.bots) if (b.eventId === eventId && b.runId === runId) b.stage = 'done';
    }
    this.bots = this.bots.filter((b) => b.stage !== 'done');
  }

  /** Keep each run's bot count current for other instances; remove the marker when a run ends. */
  private async publishRuns(finished: Bot[]) {
    const live = this.runs();
    for (const [eventId, runId] of new Map(finished.map((b) => [b.eventId, b.runId] as const))) {
      if (live.get(eventId) === runId) {
        const left = this.bots.filter((b) => b.eventId === eventId).length;
        const total = (await this.deps.redis.get(keys.crowd(eventId)))?.split(' ')[2] ?? String(left);
        await this.deps.redis.set(keys.crowd(eventId), `${runId} ${left} ${total}`, 'PX', CROWD_TTL_MS, 'XX');
      } else {
        await this.releaseCrowd(eventId, runId);
      }
    }
  }

  private runs(): Map<string, string> {
    return new Map(this.bots.map((b) => [b.eventId, b.runId] as const));
  }

  private releaseCrowd(eventId: string, runId: string) {
    return evalScript(this.deps.redis, RELEASE_CROWD_LUA, 1, keys.crowd(eventId), runId);
  }

  private async act(bot: Bot, now: number) {
    const { seats } = await this.deps.events.seats(bot.eventId);
    const { states } = await this.deps.seatMap.snapshot(bot.eventId);
    const pick = pickAdjacent(seats, (id) => states.get(id) === 'available', 1 + Math.floor(Math.random() * 4));
    if (!pick) {
      bot.stage = 'done'; // sold out
      await this.deps.room.release(bot.eventId, bot.session);
      return;
    }
    const held = await this.deps.holds.hold(bot.eventId, bot.session, pick);
    if (!held.ok) {
      bot.attempts++;
      bot.nextActionAt = now + 300 + Math.random() * 700;
      if (bot.attempts >= 4) {
        bot.stage = 'done';
        await this.deps.holds.release(bot.eventId, bot.session);
        await this.deps.room.release(bot.eventId, bot.session);
      }
      return;
    }
    const declined = Math.random() < 0.08;
    const res = await checkout(this.deps, {
      eventId: bot.eventId,
      session: bot.session,
      userId: null, // bots have no account, so no per-person limit
      idempotencyKey: randomUUID(),
      seatIds: pick,
      paymentMethod: declined ? 'pm_card_chargeDeclined' : 'pm_card_visa',
    });
    if (res.statusCode !== 201) {
      await this.deps.holds.release(bot.eventId, bot.session);
      await this.deps.room.release(bot.eventId, bot.session);
    }
    bot.stage = 'done';
  }
}

/** Find `count` adjacent available seats in one row, starting from a random row. */
export function pickAdjacent(seats: SeatRecord[], isFree: (id: string) => boolean, count: number): string[] | null {
  const rows = new Map<string, SeatRecord[]>();
  for (const s of seats) {
    const key = `${s.section}|${s.row}`;
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key)!.push(s);
  }
  const rowList = [...rows.values()];
  const offset = Math.floor(Math.random() * rowList.length);
  for (let want = count; want >= 1; want--) {
    for (let i = 0; i < rowList.length; i++) {
      const row = rowList[(i + offset) % rowList.length]!;
      let run: string[] = [];
      for (const s of row) {
        run = isFree(s.id) ? [...run, s.id] : [];
        if (run.length === want) return run;
      }
    }
  }
  return null;
}
