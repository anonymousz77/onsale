import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { limitReached, remainingSeats } from '../checkout/limits.js';
import { requireAccess, requireUser, type Services } from '../buildApp.js';
import { AppError } from '../lib/errors.js';
import { allInPrice } from '../checkout/pricing.js';
import { checkout } from '../checkout/checkout.js';
import { resetEvent } from '../events/reset.js';
import { MAX_CACHED_EVENTS } from '../events/eventsRepo.js';
import { setBounded } from '../lib/bounded.js';
import { admitIfDue } from '../queue/admission.js';
import { claimSimulatorRun } from '../sim/simulatorGate.js';
import { runMaintenance } from '../maintenance.js';
import { handleStripeEvent } from '../payments/webhooks.js';
import { lookupOrder } from '../orders/lookup.js';
import { verifyTicket } from '../tickets/verify.js';
import Stripe from 'stripe';

/** A simulator run stops after this long, well inside a 300 s Vercel function. */
const SIMULATOR_RUN_LIMIT_MS = 120_000;

const EventParams = z.object({ eventId: z.uuid() });
/** Admins send their password again on destructive calls (docs/design/accounts.md, section 6). */
const AdminPassword = z.string().min(1).max(128).optional();

const bearer = (header: string | undefined) => (header?.startsWith('Bearer ') ? header.slice(7) : undefined);

/** Constant-time comparison, so response timing can't reveal how much of a secret matched. */
function bearerMatches(header: string | undefined, secret: string): boolean {
  const given = createHash('sha256')
    .update(bearer(header) ?? '')
    .digest();
  const expected = createHash('sha256').update(secret).digest();
  return timingSafeEqual(given, expected);
}
const ErrorBody = z.object({ error: z.object({ code: z.string(), message: z.string() }).passthrough() });

export async function registerRoutes(fastify: FastifyInstance, s: Services) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const guard = requireAccess(s);

  /** ADMIN_TOKEN (scripts and CI), or a signed-in admin who sent their password again. */
  const isAdmin = async (header: string | undefined, password: string | undefined): Promise<boolean> => {
    if (s.config.ADMIN_TOKEN && bearerMatches(header, s.config.ADMIN_TOKEN)) return true;
    const token = bearer(header);
    if (!token) return false;
    const claims = await s.auth.verifyAccess(token).catch(() => null);
    if (!claims || claims.guest) return false;
    return s.auth.checkAdmin(claims.id, password);
  };

  // ---- Stripe webhooks (docs/design/payments.md, section 5) -------------------

  const webhookSecret = s.config.STRIPE_WEBHOOK_SECRET;
  if (s.config.PAYMENT_PROVIDER === 'stripe' && webhookSecret) {
    await fastify.register(async (scope) => {
      // The signature covers the exact bytes Stripe sent, so this route keeps the raw body.
      scope.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));
      scope.post(
        '/webhooks/stripe',
        // Stripe's addresses aren't ours to rate limit; the signature is this route's protection.
        { schema: { hide: true }, config: { rateLimit: false } },
        async (req) => {
          const signature = req.headers['stripe-signature'];
          let event: Stripe.Event;
          try {
            if (typeof signature !== 'string' || !Buffer.isBuffer(req.body)) throw new Error('missing signature or body');
            event = Stripe.webhooks.constructEvent(req.body, signature, webhookSecret);
          } catch {
            throw new AppError(400, 'invalid_signature', 'The webhook signature could not be verified.');
          }
          const outcome = await handleStripeEvent({ ...s, log: req.log }, event);
          return { received: true, outcome };
        },
      );
    });
  }

  // Liveness: the process is up and serving. Never touches a dependency, so a slow
  // database can't get a healthy process restarted.
  app.get('/livez', { schema: { hide: true }, config: { rateLimit: false } }, async () => ({ ok: true }));

  // Readiness: Postgres and Redis both answer. 503 otherwise, so load balancers and
  // container health checks stop sending traffic. /health is the same check.
  const readiness = async (_req: unknown, reply: FastifyReply) => {
    const [db, redis] = await Promise.allSettled([s.db.query('SELECT 1'), s.redis.ping()]);
    const ok = db.status === 'fulfilled' && redis.status === 'fulfilled';
    if (!ok) reply.code(503);
    return { ok, db: db.status === 'fulfilled', redis: redis.status === 'fulfilled' };
  };
  app.get('/readyz', { schema: { hide: true } }, readiness);
  app.get('/health', { schema: { hide: true } }, readiness);

  // Called by the scheduled GitHub Action, so maintenance still runs when nobody visits.
  app.post(
    '/internal/maintenance',
    { schema: { hide: true }, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req) => {
      if (!s.config.MAINTENANCE_TOKEN || !bearerMatches(req.headers.authorization, s.config.MAINTENANCE_TOKEN)) {
        throw new AppError(401, 'maintenance_token_required', 'A valid maintenance token is required.');
      }
      return runMaintenance(s);
    },
  );

  app.get('/metrics', { schema: { hide: true }, config: { rateLimit: false } }, async (req, reply) => {
    if (s.config.METRICS_TOKEN && !bearerMatches(req.headers.authorization, s.config.METRICS_TOKEN)) {
      throw new AppError(401, 'metrics_token_required', 'A valid metrics token is required.');
    }
    reply.header('content-type', s.metrics.registry.contentType);
    return s.metrics.registry.metrics();
  });

  app.get(
    '/events/:eventId',
    {
      schema: {
        tags: ['events'],
        summary: 'Get an event by id or slug, including its seat-map layout',
        params: z.object({ eventId: z.string().min(1).max(80) }),
      },
    },
    async (req, reply) => {
      const event = await s.events.get(req.params.eventId);
      reply.header('cache-control', 'public, s-maxage=30');
      // The real limits, so the pages never print a hold time or a seat limit of their own.
      const rules = {
        holdSeconds: s.config.HOLD_TTL_SEC,
        passSeconds: s.config.ACCESS_WINDOW_SEC,
        maxSeats: s.config.MAX_SEATS_PER_SESSION,
        admitPerSecond: s.config.ADMIT_RATE_PER_SEC,
      };
      return { ...event, rules };
    },
  );

  // The seat catalog never changes during an onsale: serve it once, cache it everywhere.
  const catalogCache = new Map<string, string>();
  app.get(
    '/events/:eventId/seats',
    {
      schema: {
        tags: ['events'],
        summary: 'Static seat catalog (section, row, number, all-in price). Cacheable.',
        params: EventParams,
      },
    },
    async (req, reply) => {
      const { eventId } = req.params;
      let body = catalogCache.get(eventId);
      if (!body) {
        const { seats } = await s.events.seats(eventId);
        body = JSON.stringify({
          seats: seats.map((seat) => ({
            id: seat.id,
            section: seat.section,
            row: seat.row,
            number: seat.number,
            priceCents: allInPrice(seat.priceCents),
          })),
        });
        setBounded(catalogCache, eventId, body, MAX_CACHED_EVENTS);
      }
      reply.header('cache-control', 'public, max-age=300').type('application/json');
      return body;
    },
  );

  app.get(
    '/events/:eventId/availability',
    {
      config: { rateLimit: { max: 240, timeWindow: '1 minute' } },
      schema: {
        tags: ['events'],
        summary: 'Live availability: one character per catalog seat (a/h/s) plus your own held seats',
        description:
          'Polled by every shopper, so it is built from a 250ms shared snapshot and is ~1 byte per seat. ' +
          'Staleness is safe: holds are validated atomically.',
        params: EventParams,
      },
    },
    async (req) => {
      const snap = await s.seatMap.snapshot(req.params.eventId);
      // The same for everyone. A buyer's own seats come from GET /cart with their access pass.
      return {
        states: snap.code,
        available: snap.available,
        sold: snap.sold,
        generatedAt: snap.at,
      };
    },
  );

  // ---- Waiting room -------------------------------------------------------

  app.post(
    '/events/:eventId/queue',
    {
      preHandler: requireUser(s),
      config: { rateLimit: { max: 20, timeWindow: '1 minute' }, triggersMaintenance: true },
      schema: {
        tags: ['queue'],
        summary:
          'Join the waiting room as the signed-in user or guest. Returns a signed queue token for polling. ' +
          'Joining again, from any tab, keeps the same place.',
        security: [{ userToken: [] }],
        params: EventParams,
        body: z.object({}).passthrough().default({}),
      },
    },
    async (req) => {
      const { eventId } = req.params;
      await s.events.get(eventId); // 404 for unknown events
      // One place in line per user: the queue session is the user id.
      const sessionId = req.user!.id;
      const result = await s.room.join(eventId, sessionId);
      if (result === 'joined') s.metrics.queueJoins.inc();
      await admitIfDue(s, eventId);
      const queueToken = await s.tokens.issueQueue({ session: sessionId, eventId });
      return { queueToken, ...(await s.room.status(eventId, sessionId)) };
    },
  );

  app.get(
    '/events/:eventId/queue/status',
    {
      config: { rateLimit: { max: 120, timeWindow: '1 minute' }, triggersMaintenance: true },
      schema: {
        tags: ['queue'],
        summary: 'Poll queue position with the queue token as a Bearer token. Returns an access pass once admitted.',
        security: [{ queueToken: [] }],
        params: EventParams,
      },
    },
    async (req) => {
      const { eventId } = req.params;
      const token = bearer(req.headers.authorization);
      if (!token) throw new AppError(401, 'queue_token_required', 'Join the queue first.');
      const claims = await s.tokens.verifyQueue(token);
      if (claims.eventId !== eventId) throw new AppError(403, 'wrong_event', 'This queue token is for a different event.');
      const sessionId = claims.session;
      await admitIfDue(s, eventId);
      const status = await s.room.status(eventId, sessionId);
      if (status.state !== 'admitted') {
        // Tell waiting buyers the truth as soon as every seat is sold, rather than letting them wait for nothing.
        const [{ seats }, sold] = await Promise.all([s.events.seats(eventId), s.holds.soldCount(eventId)]);
        if (sold >= seats.length) return { state: 'sold_out' as const };
        return status;
      }
      const accessToken = await s.tokens.issue({ session: sessionId, eventId }, status.expiresAt);
      return { ...status, accessToken };
    },
  );

  app.post(
    '/events/:eventId/queue/leave',
    {
      preHandler: guard,
      schema: {
        tags: ['queue'],
        summary: 'Leave the store early, releasing held seats and the shopping slot for the next person in line',
        security: [{ accessPass: [] }],
        params: EventParams,
      },
    },
    async (req) => {
      const { eventId } = req.params;
      const released = await s.holds.release(eventId, req.access!.session);
      await s.room.release(eventId, req.access!.session);
      return { released };
    },
  );

  // ---- Cart (seat holds) --------------------------------------------------

  app.put(
    '/events/:eventId/cart',
    {
      preHandler: guard,
      schema: {
        tags: ['cart'],
        summary: 'Atomically hold exactly these seats (all-or-nothing). Replaces any previous hold.',
        security: [{ accessPass: [] }],
        params: EventParams,
        body: z.object({ seatIds: z.array(z.uuid()).max(s.config.MAX_SEATS_PER_SESSION) }),
        response: {
          200: z.object({ seatIds: z.array(z.string()), expiresAt: z.number() }),
          409: ErrorBody,
        },
      },
    },
    async (req, reply) => {
      const { eventId } = req.params;
      const { byId } = await s.events.seats(eventId);
      const unknown = req.body.seatIds.find((id) => !byId.has(id));
      if (unknown) throw new AppError(400, 'invalid_seats', `Seat ${unknown} does not belong to this event`);

      // Don't let a buyer hold seats they could never pay for; Postgres at checkout has the final word.
      const remaining = await remainingSeats(s.db, eventId, req.access!.session);
      if (req.body.seatIds.length > remaining) throw limitReached(remaining);

      const result = await s.holds.hold(eventId, req.access!.session, req.body.seatIds);
      s.metrics.holdAttempts.inc({ result: result.ok ? 'ok' : result.reason });
      if (!result.ok) {
        return reply.status(409).send({
          error: {
            code: result.reason === 'sold' ? 'seat_sold' : 'seat_held',
            message: result.reason === 'sold' ? 'That seat has just sold.' : 'Someone else is holding that seat right now.',
            seatId: result.seatId,
          },
        });
      }
      return { seatIds: result.seatIds, expiresAt: result.expiresAt };
    },
  );

  app.get(
    '/events/:eventId/cart',
    { preHandler: guard, schema: { tags: ['cart'], security: [{ accessPass: [] }], params: EventParams } },
    async (req) => {
      const [cart, remaining] = await Promise.all([
        s.holds.cart(req.params.eventId, req.access!.session),
        remainingSeats(s.db, req.params.eventId, req.access!.session),
      ]);
      return { ...cart, remaining };
    },
  );

  app.delete(
    '/events/:eventId/cart',
    { preHandler: guard, schema: { tags: ['cart'], security: [{ accessPass: [] }], params: EventParams } },
    async (req) => ({ released: await s.holds.release(req.params.eventId, req.access!.session) }),
  );

  // ---- Checkout -----------------------------------------------------------

  app.post(
    '/events/:eventId/checkout',
    {
      preHandler: guard,
      config: { rateLimit: { max: 20, timeWindow: '1 minute' }, triggersMaintenance: true },
      schema: {
        tags: ['checkout'],
        summary: 'Pay for held seats. Requires an Idempotency-Key header; retries are safe.',
        security: [{ accessPass: [] }],
        params: EventParams,
        headers: z.object({ 'idempotency-key': z.string().min(8).max(100) }).passthrough(),
        body: z.object({
          seatIds: z.array(z.uuid()).min(1).max(s.config.MAX_SEATS_PER_SESSION),
          paymentMethod: z.enum(['pm_card_visa', 'pm_card_chargeDeclined', 'pm_card_visa_slow']),
        }),
      },
    },
    async (req, reply) => {
      const result = await checkout(s, {
        eventId: req.params.eventId,
        session: req.access!.session,
        userId: req.access!.session,
        idempotencyKey: req.headers['idempotency-key'],
        seatIds: req.body.seatIds,
        paymentMethod: req.body.paymentMethod,
      });
      // Replays come through here too, so every answer about an order carries a fresh token,
      // and no token is ever stored with the idempotency record.
      const body = result.body as { orderId?: string };
      const withToken =
        typeof body.orderId === 'string' ? { ...body, orderToken: await s.tokens.issueOrder(body.orderId) } : body;
      return reply.status(result.statusCode).send(withToken);
    },
  );

  // ---- Orders -------------------------------------------------------------

  app.get(
    '/orders/:orderId',
    {
      schema: {
        tags: ['checkout'],
        summary: "An order and its tickets. Authorize with the orderToken checkout returned, or as the order's owner.",
        security: [{ orderToken: [] }, { userToken: [] }],
        params: z.object({ orderId: z.uuid() }),
      },
    },
    async (req, reply) => {
      const token = bearer(req.headers.authorization);
      if (!token) throw new AppError(401, 'auth_required', 'Sign in, or open the order from the device you bought on.');
      // The order token first; otherwise it must be the owner's user token (accounts.md, section 3.7).
      const tokenOrder = await s.tokens.verifyOrder(token).catch(() => null);
      if (tokenOrder !== null) {
        if (tokenOrder !== req.params.orderId) throw new AppError(403, 'forbidden', 'This token is for a different order.');
      } else {
        const user = await s.auth.verifyAccess(token);
        const { rows } = await s.db.query<{ user_id: string | null }>('SELECT user_id FROM orders WHERE id = $1', [
          req.params.orderId,
        ]);
        if (!rows[0]) throw new AppError(404, 'order_not_found', 'This order no longer exists. The demo may have been reset.');
        if (rows[0].user_id !== user.id) throw new AppError(403, 'forbidden', 'This order belongs to someone else.');
      }
      reply.header('cache-control', 'no-store');
      return lookupOrder({ ...s, payments: s.lookupPayments }, req.params.orderId);
    },
  );

  // ---- Entry check -------------------------------------------------------

  app.post(
    '/tickets/verify',
    {
      // Open in this demo; a real venue would authenticate its scanner devices.
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['tickets'],
        summary: 'Check a ticket at the door: valid once, then "already used".',
        body: z.object({ code: z.string().min(10).max(1000), eventId: z.uuid() }),
      },
    },
    async (req) => verifyTicket(s, req.body.code, req.body.eventId),
  );

  // ---- Ops & demo ---------------------------------------------------------

  app.get(
    '/events/:eventId/stats',
    { schema: { tags: ['ops'], summary: 'Live onsale telemetry for the ops dashboard', params: EventParams } },
    async (req, reply) => {
      const stats = await s.stats.get(req.params.eventId);
      reply.header('cache-control', 'public, s-maxage=1, stale-while-revalidate=2');
      return stats;
    },
  );

  app.post(
    '/events/:eventId/simulate',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['ops'],
        summary:
          'Release a synthetic crowd into the onsale. Open in the demo; otherwise for admins (user token and ' +
          'password, or ADMIN_TOKEN). The run caps apply to everyone.',
        security: [{}, { userToken: [] }, { adminToken: [] }],
        params: EventParams,
        body: z.object({ bots: z.number().int().min(1).max(2000), password: AdminPassword }),
      },
    },
    async (req) => {
      const { eventId } = req.params;
      if (!s.config.DEMO_MODE && !(await isAdmin(req.headers.authorization, req.body.password))) {
        throw new AppError(403, 'admin_required', 'Only an admin can start the crowd simulator here.');
      }
      await s.events.get(eventId);
      // Checked before claiming a run, so a click on a sold-out onsale doesn't use up the budget.
      if (await s.simulator.isSoldOut(eventId)) {
        throw new AppError(409, 'sold_out', 'This onsale is sold out. Reset it to release a new crowd.');
      }
      await claimSimulatorRun(s.redis, s.config);
      if (await s.simulator.isRunning(eventId))
        throw new AppError(409, 'simulator_running', 'A crowd is already on its way. Watch it sell out first.');
      const spawned = await s.simulator.spawn(eventId, Math.min(req.body.bots, s.config.SIMULATOR_MAX_BOTS));
      if (spawned === 0) throw new AppError(409, 'sold_out', 'This onsale is sold out. Reset it to release a new crowd.');
      // The bots run after the response; on Vercel waitUntil keeps the function alive for them.
      s.background(s.simulator.drain(eventId, SIMULATOR_RUN_LIMIT_MS));
      return { spawned };
    },
  );

  app.post(
    '/events/:eventId/reset',
    {
      config: { rateLimit: { max: 3, timeWindow: '1 minute' } },
      schema: {
        tags: ['ops'],
        summary:
          'Reset the onsale. For admins (user token and password, or ADMIN_TOKEN); in the demo, also for anyone ' +
          'once the event is at least 90% sold.',
        security: [{}, { userToken: [] }, { adminToken: [] }],
        params: EventParams,
        // Optional: scripts and the maintenance workflow POST with no body at all.
        body: z.object({ password: AdminPassword }).passthrough().nullish(),
      },
    },
    async (req) => {
      const { eventId } = req.params;
      if (!(await isAdmin(req.headers.authorization, req.body?.password))) {
        if (!s.config.DEMO_MODE) throw new AppError(403, 'admin_required', 'Only an admin can reset the onsale.');
        const { seats } = await s.events.seats(eventId);
        const { ticketsSold } = await s.events.salesSummary(eventId);
        if (ticketsSold < seats.length * 0.9) {
          throw new AppError(403, 'reset_not_allowed', 'The demo can be reset once it is at least 90% sold.');
        }
      }
      s.simulator.clear(eventId);
      await resetEvent(s, eventId);
      return { ok: true };
    },
  );
}
