import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import type { Config } from './config.js';
import type { Db } from './db/pool.js';
import type { Redis } from './lib/redis.js';
import { AppError } from './lib/errors.js';
import { createMetrics, type Metrics } from './lib/metrics.js';
import { WaitingRoom } from './queue/waitingRoom.js';
import { AccessTokens, type AccessClaims } from './queue/accessToken.js';
import { SeatHolds } from './holds/seatHolds.js';
import { EventsRepo } from './events/eventsRepo.js';
import { SeatMapCache } from './events/seatMapCache.js';
import { StatsCache } from './events/statsCache.js';
import { createBackground, type Background } from './lib/background.js';
import { sentryReporter, type ReportError } from './lib/errorReporting.js';
import { createMaintenanceTrigger } from './maintenance.js';
import { IdempotencyStore } from './checkout/idempotency.js';
import { MockPaymentProvider, StripePaymentProvider, type PaymentProvider } from './payments/provider.js';
import { CrowdSimulator } from './sim/simulator.js';
import { registerRoutes } from './routes/index.js';
import { TicketCodes } from './tickets/codes.js';
import { Outbox } from './outbox/outbox.js';
import { BuiltinAuth } from './auth/builtin.js';
import type { AuthProvider } from './auth/provider.js';
import { UserTokens, type UserClaims } from './auth/tokens.js';
import { registerAuthRoutes } from './routes/auth.js';

export interface Services {
  config: Config;
  db: Db;
  redis: Redis;
  metrics: Metrics;
  room: WaitingRoom;
  tokens: AccessTokens;
  holds: SeatHolds;
  events: EventsRepo;
  seatMap: SeatMapCache;
  stats: StatsCache;
  idempotency: IdempotencyStore;
  payments: PaymentProvider;
  /** The same provider with a short timeout and no retries, for settling inside a buyer's request. */
  lookupPayments: PaymentProvider;
  simulator: CrowdSimulator;
  /** Signs and verifies ticket codes. */
  tickets: TicketCodes;
  /** Side effects of status changes, such as issuing tickets. */
  outbox: Outbox;
  /** Run work after the response (waitUntil on Vercel). */
  background: Background;
  /** Unexpected failures go to error monitoring (Sentry when SENTRY_DSN is set). */
  reportError: ReportError;
  log: CrowdSimulatorLog;
  /** Who a buyer is: guests, accounts and their tokens. */
  auth: AuthProvider;
}

declare module 'fastify' {
  interface FastifyRequest {
    access?: AccessClaims;
    user?: UserClaims;
  }
  interface FastifyContextConfig {
    /** Responses from this route may kick off background maintenance (at most every 30 s). */
    triggersMaintenance?: boolean;
  }
}

export function createServices(
  config: Config,
  db: Db,
  redis: Redis,
  log: CrowdSimulatorLog,
  payments?: PaymentProvider,
): Services {
  const metrics = createMetrics();
  const room = new WaitingRoom(redis, {
    admitRatePerSec: config.ADMIT_RATE_PER_SEC,
    maxActive: config.MAX_ACTIVE_SESSIONS,
    accessWindowSec: config.ACCESS_WINDOW_SEC,
    onAdmitted: (_eventId, count) => metrics.queueAdmitted.inc(count),
  });
  const holds = new SeatHolds(redis, config.HOLD_TTL_SEC);
  const events = new EventsRepo(db, holds, config.NODE_ENV === 'test' ? 0 : 5_000);
  const seatMap = new SeatMapCache(events, holds, config.NODE_ENV === 'test' ? 0 : 250);
  const idempotency = new IdempotencyStore(db);
  const provider =
    payments ??
    (config.PAYMENT_PROVIDER === 'stripe'
      ? new StripePaymentProvider(config.STRIPE_SECRET_KEY!, undefined, {
          timeoutMs: config.STRIPE_TIMEOUT_MS,
          maxNetworkRetries: config.STRIPE_MAX_NETWORK_RETRIES,
        })
      : new MockPaymentProvider());
  const lookupPayments =
    payments ??
    (config.PAYMENT_PROVIDER === 'stripe'
      ? new StripePaymentProvider(config.STRIPE_SECRET_KEY!, undefined, { timeoutMs: 5_000, maxNetworkRetries: 0 })
      : provider);
  const tokens = new AccessTokens(config.ACCESS_TOKEN_SECRET);
  // Background failures are caught (never unhandled), so they are reported explicitly.
  let reportError: ReportError = () => undefined;
  const background = createBackground(log, (err) => reportError(err, { where: 'background' }));
  reportError = sentryReporter(background);
  const tickets = new TicketCodes(config.TICKET_SIGNING_KEY);
  const outbox = new Outbox({ db, tickets, background, onParked: () => metrics.outboxParked.inc(), log });
  const simulator = new CrowdSimulator(
    { db, redis, holds, room, payments: provider, idempotency, metrics, events, seatMap, outbox },
    log,
  );
  const stats = new StatsCache({ config, events, room, seatMap, simulator, redis });
  return {
    config,
    db,
    redis,
    metrics,
    room,
    tokens,
    holds,
    events,
    seatMap,
    stats,
    idempotency,
    payments: provider,
    lookupPayments,
    simulator,
    tickets,
    outbox,
    background,
    reportError,
    log,
    auth: new BuiltinAuth({ db, redis, tokens: new UserTokens(config.AUTH_SIGNING_KEY) }),
  };
}

type CrowdSimulatorLog = { error: (o: object, msg: string) => void };

/**
 * The address to rate-limit on. On a platform that sets a trusted client-IP header
 * (Vercel's x-real-ip), use it; otherwise Fastify's req.ip, which honours
 * X-Forwarded-For only for the configured number of trusted proxies.
 */
export function clientIp(req: FastifyRequest, header?: string): string {
  const value = header ? req.headers[header] : undefined;
  const first = (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim();
  return first || req.ip;
}

export async function buildApp(services: Services): Promise<FastifyInstance> {
  const { config, metrics } = services;
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: ['req.headers.authorization'],
            transport: config.NODE_ENV === 'development' ? { target: 'pino-pretty' } : undefined,
          },
    // Off by default: trusting X-Forwarded-For from anyone lets a client choose its own IP
    // (and so its own rate-limit bucket). TRUST_PROXY names the proxies to trust.
    trustProxy: config.TRUST_PROXY ?? false,
    // Accept a caller's request id only if it is short and plain, so it can't flood or forge log lines.
    genReqId: (req) => {
      const given = req.headers['x-request-id'];
      return typeof given === 'string' && /^[A-Za-z0-9._:-]{1,64}$/.test(given) ? given : crypto.randomUUID();
    },
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // Behind a proxy with nothing trusted, every visitor has the proxy's address and shares
  // one rate-limit bucket. Say so once, rather than silently throttling the whole audience.
  if (!config.TRUST_PROXY && !config.CLIENT_IP_HEADER) {
    let warned = false;
    app.addHook('onRequest', async (req) => {
      if (warned || !req.headers['x-forwarded-for']) return;
      warned = true;
      app.log.warn(
        'Requests carry X-Forwarded-For but no proxy is trusted, so every client shares the rate limit of the proxy address. ' +
          'Set TRUST_PROXY to your proxy addresses, or CLIENT_IP_HEADER to the header your platform sets.',
      );
    });
  }

  // Serverless has no timer: busy routes start maintenance alongside their response instead.
  // onSend, not onResponse: waitUntil must be called while the request is still in flight,
  // or Vercel may suspend the function before the work finishes. The work itself runs in
  // the background, so the response isn't delayed.
  const triggerMaintenance = createMaintenanceTrigger(services);
  app.addHook('onSend', async (req, _reply, payload) => {
    if (req.routeOptions.config?.triggersMaintenance) triggerMaintenance();
    return payload;
  });

  await app.register(helmet, {
    // The API is called cross-origin by the web app; responses must stay readable there.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  });
  await app.register(cors, {
    origin: config.CORS_ORIGIN.split(',').map((s) => s.trim()),
    // @fastify/cors only allows GET, HEAD and POST by default; the cart uses PUT and DELETE.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['content-type', 'authorization', 'idempotency-key'],
  });
  if (config.RATE_LIMIT_ENABLED)
    await app.register(rateLimit, {
      global: true,
      max: config.RATE_LIMIT_PER_MIN,
      timeWindow: '1 minute',
      keyGenerator: (req) => clientIp(req, config.CLIENT_IP_HEADER),
      redis: config.NODE_ENV === 'test' || config.RATE_LIMIT_STORE === 'memory' ? undefined : services.redis,
      nameSpace: 'rl:',
      skipOnError: true, // fail open: a Redis blip must not take the storefront down
    });
  await app.register(swagger, {
    openapi: {
      info: {
        title: 'Onsale API',
        description: 'High-concurrency ticket onsale engine: waiting room, atomic seat holds, idempotent checkout.',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          accessPass: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          queueToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          orderToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          userToken: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' },
          adminToken: { type: 'http', scheme: 'bearer', description: 'ADMIN_TOKEN, for scripts and CI' },
        },
      },
    },
    transform: jsonSchemaTransform,
  });
  // staticCSP: the docs page sets a CSP that allows its own bundled assets. Swagger UI's
  // bundle also sets inline styles, so styles (never scripts) may be inline on /docs only.
  await app.register(swaggerUi, {
    routePrefix: '/docs',
    staticCSP: true,
    transformStaticCSP: (header) =>
      header.replace(/style-src ([^;]*)/, (m, v: string) => (v.includes("'unsafe-inline'") ? m : `${m} 'unsafe-inline'`)),
  });

  app.addHook('onResponse', async (req, reply) => {
    metrics.httpDuration
      .labels(req.method, req.routeOptions.url ?? 'unmatched', String(reply.statusCode))
      .observe(reply.elapsedTime / 1000);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.statusCode).send({ error: { code: err.code, message: err.message, ...err.details } });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.status(400).send({
        error: { code: 'validation_error', message: 'Request is invalid', issues: err.validation.map((v) => v.message) },
      });
    }
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      return reply.status(status).send({ error: { code: 'request_error', message: (err as Error).message } });
    }
    req.log.error({ err }, 'unhandled error');
    services.reportError(err, { method: req.method, route: req.routeOptions.url ?? req.url, requestId: req.id });
    return reply.status(500).send({ error: { code: 'internal_error', message: 'Something went wrong', requestId: req.id } });
  });

  await registerRoutes(app, services);
  await registerAuthRoutes(app, services);
  return app;
}

/** Guard for routes that need a signed-in user or guest (docs/design/accounts.md, section 3.7). */
export function requireUser(services: Services) {
  return async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new AppError(401, 'auth_required', 'Sign in or continue as a guest.');
    req.user = await services.auth.verifyAccess(header.slice(7));
  };
}

/** Guard for routes only admitted shoppers may call. */
export function requireAccess(services: Services) {
  return async (req: FastifyRequest<{ Params: { eventId: string } }>) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new AppError(401, 'access_required', 'You need to pass through the waiting room first.');
    }
    const claims = await services.tokens.verify(header.slice(7));
    if (claims.eventId !== req.params.eventId)
      throw new AppError(403, 'wrong_event', 'This access pass is for a different event.');
    if (!(await services.room.isActive(claims.eventId, claims.session))) {
      throw new AppError(401, 'access_expired', 'Your shopping window has ended. Please rejoin the queue.');
    }
    req.access = claims;
  };
}
