import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { clientIp, requireUser, type Services } from '../buildApp.js';
import { AppError } from '../lib/errors.js';

const Email = z.string().trim().toLowerCase().pipe(z.email().max(254));
const Password = z.string().min(8, 'Use at least 8 characters').max(128);
const Token = z.string().min(1).max(2000);

/** Guests, accounts and the current user (docs/design/accounts.md, section 3.6). */
export async function registerAuthRoutes(fastify: FastifyInstance, s: Services) {
  const app = fastify.withTypeProvider<ZodTypeProvider>();
  const user = requireUser(s);

  /** Count the outcome; a lockout (429) is "limited", any other refusal "rejected". */
  const counted = async <T>(action: 'guest' | 'signup' | 'signin' | 'refresh', work: () => Promise<T>): Promise<T> => {
    try {
      const result = await work();
      s.metrics.authAttempts.inc({ action, result: 'ok' });
      return result;
    } catch (err) {
      if (err instanceof AppError) {
        s.metrics.authAttempts.inc({ action, result: err.statusCode === 429 ? 'limited' : 'rejected' });
      }
      throw err;
    }
  };

  app.post(
    '/auth/guest',
    {
      config: { rateLimit: { max: s.config.AUTH_GUEST_RATE_PER_MIN, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], summary: 'Start as a guest. Writes nothing until the guest buys.' },
    },
    async (_req, reply) => reply.status(201).send(await counted('guest', () => s.auth.guest())),
  );

  app.post(
    '/auth/signup',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        summary: "Create an account. With a guest's refresh token as guestToken, that guest becomes the account.",
        body: z.object({ email: Email, password: Password, guestToken: Token.optional() }),
      },
    },
    async (req, reply) =>
      reply
        .status(201)
        .send(await counted('signup', () => s.auth.signup(req.body.email, req.body.password, req.body.guestToken))),
  );

  app.post(
    '/auth/signin',
    {
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        summary: "Sign in. With a guest's refresh token as guestToken, the guest's orders move to this account.",
        body: z.object({ email: Email, password: z.string().min(1).max(128), guestToken: Token.optional() }),
      },
    },
    async (req) =>
      counted('signin', () =>
        s.auth.signin(req.body.email, req.body.password, clientIp(req, s.config.CLIENT_IP_HEADER), req.body.guestToken),
      ),
  );

  app.post(
    '/auth/refresh',
    {
      config: { rateLimit: { max: 60, timeWindow: '1 minute' } },
      schema: {
        tags: ['auth'],
        summary: 'Get a fresh access token. Refresh tokens can be reused, so tabs never race.',
        body: z.object({ refreshToken: Token }),
      },
    },
    async (req) => counted('refresh', () => s.auth.refresh(req.body.refreshToken)),
  );

  app.post(
    '/auth/signout-everywhere',
    {
      preHandler: user,
      config: { rateLimit: { max: 10, timeWindow: '1 minute' } },
      schema: { tags: ['auth'], summary: 'End every session of this account.', security: [{ userToken: [] }] },
    },
    async (req, reply) => {
      if (req.user!.guest) throw new AppError(403, 'guest_not_allowed', 'Guests have nothing to sign out of.');
      await s.auth.signoutEverywhere(req.user!.id);
      return reply.status(204).send();
    },
  );

  app.get(
    '/me/orders',
    {
      preHandler: user,
      schema: { tags: ['auth'], summary: "The current user's orders, newest first (at most 50).", security: [{ userToken: [] }] },
    },
    async (req, reply) => {
      const { rows } = await s.db.query<{
        id: string;
        event_id: string;
        status: string;
        created_at: Date;
        total_cents: number;
        seats: { id: string; section: string; row: string; number: number }[];
        ticket_count: number;
      }>(
        `SELECT o.id, o.event_id, o.status, o.created_at, o.total_cents,
                COALESCE(json_agg(json_build_object('id', st.id, 'section', st.section, 'row', st.row_label, 'number', st.seat_number)
                         ORDER BY st.section, st.row_label, st.seat_number) FILTER (WHERE st.id IS NOT NULL), '[]') AS seats,
                (SELECT count(*)::int FROM tickets t WHERE t.order_id = o.id) AS ticket_count
           FROM orders o
           LEFT JOIN order_seats os ON os.order_id = o.id
           LEFT JOIN seats st ON st.id = os.seat_id
          WHERE o.user_id = $1
          GROUP BY o.id
          ORDER BY o.created_at DESC
          LIMIT 50`,
        [req.user!.id],
      );
      reply.header('cache-control', 'no-store');
      return {
        orders: rows.map((r) => ({
          orderId: r.id,
          eventId: r.event_id,
          status: r.status,
          createdAt: r.created_at.toISOString(),
          totalCents: r.total_cents,
          seats: r.seats,
          ticketCount: r.ticket_count,
        })),
      };
    },
  );

  app.get(
    '/me',
    { preHandler: user, schema: { tags: ['auth'], summary: 'The current user.', security: [{ userToken: [] }] } },
    async (req, reply) => reply.header('cache-control', 'no-store').send(await s.auth.user(req.user!)),
  );
}
