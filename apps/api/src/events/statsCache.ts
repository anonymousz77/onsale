import type { Config } from '../config.js';
import type { WaitingRoom } from '../queue/waitingRoom.js';
import type { CrowdSimulator } from '../sim/simulator.js';
import { setBounded } from '../lib/bounded.js';
import type { Redis } from '../lib/redis.js';
import { nextSimulatorRunAt } from '../sim/simulatorGate.js';
import { MAX_CACHED_EVENTS, type EventsRepo } from './eventsRepo.js';
import type { SeatMapCache } from './seatMapCache.js';

export type EventStats = Awaited<ReturnType<StatsCache['build']>>;

/**
 * Shared onsale telemetry for the landing page and the ops dashboard.
 *
 * Every visitor polls it, and the sales figures cost a Postgres query on the same
 * pool that checkout uses. So it is computed at most once per `ttlMs` per event, by
 * one caller, however many visitors ask (the same single-flight pattern as
 * SeatMapCache), and the route lets the CDN serve it in between.
 */
export class StatsCache {
  private readonly snapshots = new Map<string, { stats: EventStats; at: number }>();
  private readonly inflight = new Map<string, Promise<EventStats>>();

  constructor(
    private readonly s: {
      config: Pick<Config, 'DEMO_MODE' | 'SIMULATOR_MAX_BOTS'>;
      events: EventsRepo;
      room: WaitingRoom;
      seatMap: SeatMapCache;
      simulator: CrowdSimulator;
      redis: Redis;
    },
    private readonly ttlMs = 1000,
  ) {}

  async get(eventId: string, now = Date.now()): Promise<EventStats> {
    const cached = this.snapshots.get(eventId);
    if (cached && now - cached.at < this.ttlMs) return cached.stats;
    let pending = this.inflight.get(eventId);
    if (!pending) {
      pending = this.build(eventId).finally(() => this.inflight.delete(eventId));
      this.inflight.set(eventId, pending);
    }
    return pending;
  }

  invalidate(eventId: string): void {
    this.snapshots.delete(eventId);
  }

  private async build(eventId: string) {
    const { seats } = await this.s.events.seats(eventId);
    const [queue, sales, snap] = await Promise.all([
      this.s.room.snapshot(eventId),
      this.s.events.salesSummary(eventId),
      this.s.seatMap.snapshot(eventId),
    ]);
    let held = 0;
    for (const st of snap.states.values()) if (st === 'held') held++;
    const stats = {
      queue,
      sales: { ...sales, capacity: seats.length, held },
      simulator: {
        activeBots: await this.s.simulator.activeFor(eventId),
        runTotal: await this.s.simulator.runTotal(eventId),
        nextRunAt: await nextSimulatorRunAt(this.s.redis),
        enabled: this.s.config.DEMO_MODE,
        maxBots: this.s.config.SIMULATOR_MAX_BOTS,
      },
      generatedAt: Date.now(),
    };
    setBounded(this.snapshots, eventId, { stats, at: Date.now() }, MAX_CACHED_EVENTS);
    return stats;
  }
}
