import { z } from 'zod';

/**
 * All runtime configuration is validated once at startup.
 * A misconfigured deploy should fail fast with a readable error,
 * not half-work and fail on the first checkout.
 */
const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  HOST: z.string().default('0.0.0.0'),
  // Matches docker-compose.yml, so `docker compose up -d postgres redis && npm run dev` works with no .env.
  DATABASE_URL: z.string().url().default('postgres://postgres:postgres@localhost:5432/onsale'),
  // Validated without echoing the value: a bad paste must never print a password into logs.
  REDIS_URL: z
    .string()
    .regex(/^rediss?:\/\/\S+$/, 'must be a single redis:// or rediss:// URL (copy only the URL, not a redis-cli command)')
    .default('redis://localhost:6379'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),

  /** HMAC secret for signing queue tokens and access passes. Required outside development and test. */
  ACCESS_TOKEN_SECRET: z.string().min(32).optional(),
  /** Shared secret for admin actions (reset the onsale at any time). Unset = admin disabled. */
  ADMIN_TOKEN: z.string().min(16).optional(),
  /** When set, GET /metrics requires it as a Bearer token. */
  METRICS_TOKEN: z.string().min(16).optional(),

  /** How many queued sessions are admitted per second. */
  ADMIT_RATE_PER_SEC: z.coerce.number().int().positive().default(25),
  /** Maximum sessions allowed inside the "store" at once (protects downstream). */
  MAX_ACTIVE_SESSIONS: z.coerce.number().int().positive().default(400),
  /** How long an admitted session may shop before it must re-queue. */
  ACCESS_WINDOW_SEC: z.coerce.number().int().positive().default(600),
  /** How long a seat hold lasts before seats return to the pool. */
  HOLD_TTL_SEC: z.coerce.number().int().positive().default(300),
  MAX_SEATS_PER_SESSION: z.coerce.number().int().positive().default(8),

  /** 'mock' needs no account and is used by the public demo; 'stripe' uses PaymentIntents in test mode. */
  PAYMENT_PROVIDER: z.enum(['mock', 'stripe']).default('mock'),
  STRIPE_SECRET_KEY: z.string().optional(),

  /** Run the admission loop in this process. Disable to run it as a separate worker. */
  RUN_ADMITTER: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * Public demo behaviour: anyone may release simulated buyers, reset a sold-out onsale,
   * and a sold-out onsale resets itself. Off by default; on only for the live demo.
   */
  DEMO_MODE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /** Per-IP rate limiting. Disable only for load tests where all traffic comes from one machine. */
  RATE_LIMIT_ENABLED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /** 'redis' shares limits across instances; 'memory' saves Redis commands on single-instance free-tier deploys. */
  RATE_LIMIT_STORE: z.enum(['redis', 'memory']).default('redis'),
  /** Requests per client per minute. */
  RATE_LIMIT_PER_MIN: z.coerce.number().int().positive().default(300),
  /**
   * Addresses of the reverse proxies in front of the API whose X-Forwarded-For to trust:
   * comma-separated IPs, CIDRs or proxy-addr names (e.g. "loopback, 10.0.0.0/8"). Unset
   * (default) trusts none, so a client can't pick its own address by sending the header.
   * (A bare hop count is not offered: it can't verify who sent the header.)
   */
  TRUST_PROXY: z.string().trim().min(1).optional(),
  /**
   * A header the platform sets to the real client address, used instead of the socket
   * address. Defaults to Vercel's x-real-ip when running on Vercel; unset elsewhere.
   */
  CLIENT_IP_HEADER: z.string().toLowerCase().optional(),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Timeouts: a slow dependency must fail a request, never hang it (or a shutdown) forever.
  /** Give up opening a Postgres connection after this long. */
  PG_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  /** Postgres cancels any single statement that runs longer than this. */
  PG_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  /** Postgres ends a session that sits idle inside an open transaction for this long. */
  PG_IDLE_IN_TX_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /** A Redis command that gets no reply within this long fails. */
  REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().positive().default(2_000),
  /** Give up opening a Redis connection after this long. */
  REDIS_CONNECT_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  /** Per-request timeout for Stripe API calls. */
  STRIPE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  /** Stripe retries network failures this many times (safe: every call carries an idempotency key). */
  STRIPE_MAX_NETWORK_RETRIES: z.coerce.number().int().min(0).default(2),
  /** Graceful shutdown waits this long for in-flight work, then exits anyway. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
});

const DEV_ONLY_SECRET = 'dev-only-secret-change-me-0123456789abcdef';

export type Config = Omit<z.infer<typeof EnvSchema>, 'ACCESS_TOKEN_SECRET'> & { ACCESS_TOKEN_SECRET: string };

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  const parsedCfg = parsed.data;
  const localOnly = parsedCfg.NODE_ENV === 'development' || parsedCfg.NODE_ENV === 'test';
  if (!parsedCfg.ACCESS_TOKEN_SECRET && !localOnly) {
    throw new Error('ACCESS_TOKEN_SECRET must be set (at least 32 characters) outside development and test');
  }
  const cfg: Config = { ...parsedCfg, ACCESS_TOKEN_SECRET: parsedCfg.ACCESS_TOKEN_SECRET ?? DEV_ONLY_SECRET };
  if (!cfg.CLIENT_IP_HEADER && env.VERCEL === '1') cfg.CLIENT_IP_HEADER = 'x-real-ip';
  if (!localOnly && cfg.ACCESS_TOKEN_SECRET === DEV_ONLY_SECRET) {
    throw new Error('ACCESS_TOKEN_SECRET must be set to a real secret outside development and test');
  }
  if (cfg.PAYMENT_PROVIDER === 'stripe' && !cfg.STRIPE_SECRET_KEY) {
    throw new Error('STRIPE_SECRET_KEY is required when PAYMENT_PROVIDER=stripe');
  }
  if (cfg.STRIPE_SECRET_KEY?.startsWith('sk_live')) {
    throw new Error('Refusing to start with a live Stripe key: this project is test-mode only');
  }
  return cfg;
}
