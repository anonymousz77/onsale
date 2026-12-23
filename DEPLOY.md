# Deploying

The live demo runs entirely on free plans:

| Piece | Service | Notes |
| --- | --- | --- |
| API | Vercel Function (Fastify, Fluid compute) | project `onsale-api`, root `apps/api` |
| Web | Vercel static site (Vite) | project `onsale-web`, root `apps/web` |
| Postgres | Neon, through the Vercel Marketplace | free plan, `iad1` |
| Redis | Upstash, through the Vercel Marketplace | free plan, `iad1` |
| Maintenance schedule | GitHub Actions | `.github/workflows/maintenance.yml` |

Live: web at <https://onsale-live.vercel.app>, API at <https://onsale-api.vercel.app>
(docs at `/docs`).

## How a deploy works

1. Vercel installs the workspace and runs the API's build command, `npm run release`
   (`apps/api/vercel.json`). The release step migrates the database, sets the
   statement and idle-in-transaction timeouts on the database role, and seeds the demo
   event. Migrations use `DATABASE_URL_UNPOOLED` (a direct connection), because they take
   a session advisory lock.
2. Vercel bundles `apps/api/src/server.ts` as one function. At boot it checks that the
   schema is at `SCHEMA_VERSION` and refuses to serve if it isn't. It never migrates.
3. At runtime the API uses the pooled `DATABASE_URL` with a pool of 3 connections. Behind
   a transaction pooler it runs no per-session `SET`, which is why the release step puts
   the timeouts on the role. Verified on Neon's pooler: the role's timeouts apply, while
   timeouts passed as startup parameters are silently ignored.

See [ADR 6](docs/adr/0006-serverless-maintenance.md) for how maintenance and the crowd
simulator work without a long-running process.

## Setting it up from scratch

1. **Projects.** Create two Vercel projects from this repository: `onsale-api` with root
   directory `apps/api` (framework preset Fastify) and `onsale-web` with root directory
   `apps/web` (preset Vite). Use Node 22.
2. **Storage.** In the Vercel Marketplace, add Neon (free plan) and Upstash for Redis
   (free plan), both in `iad1`, and connect them to `onsale-api`. Neon provides
   `DATABASE_URL` and `DATABASE_URL_UNPOOLED`. Upstash provides the Redis URL; set
   `REDIS_URL` to its `rediss://` URL if the integration uses another name.
3. **API environment variables** (Production and Preview):

   | Variable | Value |
   | --- | --- |
   | `ACCESS_TOKEN_SECRET` | random, 64 hex characters |
   | `TICKET_SIGNING_KEY` | Ed25519 private key, PKCS8 DER, base64 (signs ticket QR codes) |
   | `ADMIN_TOKEN` | random; for scripts and CI: resets the onsale and starts the simulator at any time |
   | `METRICS_TOKEN` | random; required to read `/metrics` |
   | `MAINTENANCE_TOKEN` | random; same value as the GitHub secret below |
   | `DEMO_MODE` | `true` for the public demo (simulator, visitor resets, auto-reset) |
   | `CORS_ORIGIN` | the web URLs, comma-separated |
   | `AUTH_SIGNING_KEY` | Ed25519 key for user tokens (generated like the ticket key below) |
   | `AUTH_GUEST_RATE_PER_MIN` | optional; guests one IP may create per minute (default 20) |
   | `SENTRY_DSN` | optional; the `onsale-api` Sentry project's DSN. Unset means no error reports |
   | `SENTRY_TRACES_SAMPLE_RATE` | optional; share of requests traced (default 0.05) |

   Generate secrets with `openssl rand -hex 32` and pipe them straight into
   `vercel env add NAME production`, so they never appear in your terminal history. The
   ticket key comes from Node instead:

   ```sh
   node -e "console.log(require('crypto').generateKeyPairSync('ed25519').privateKey.export({format:'der',type:'pkcs8'}).toString('base64'))" \
     | vercel env add TICKET_SIGNING_KEY production
   ```

   Changing it invalidates every ticket already issued. `AUTH_SIGNING_KEY` is made the same
   way (`| vercel env add AUTH_SIGNING_KEY production`); changing it signs everyone out, and
   guests lose their guest identity.

   On Vercel (`VERCEL=1`) these default automatically: `PG_POOL_MAX=3`,
   `DATABASE_POOLER=transaction`, `MAINTENANCE_INTERVAL_MS=0`, `CLIENT_IP_HEADER=x-real-ip`,
   `RATE_LIMIT_STORE=memory` and the simulator caps below. Any of them can be overridden.
4. **Web environment variables:** `VITE_API_URL=https://onsale-api.vercel.app`, and
   optionally `VITE_SENTRY_DSN` (the `onsale-web` Sentry project's DSN, a public value, so
   add it with `--type config`). `VITE_SENTRY_ENVIRONMENT` and `VITE_SENTRY_RELEASE` are
   optional labels for those reports (the environment defaults to the build mode). The web
   app's Content-Security-Policy (`apps/web/vercel.json`) allows only that API origin and
   Sentry's ingest host; change them together.

   Error reports never include request bodies, cookies or auth headers, so passwords and
   tokens stay out of Sentry. Web builds ship public source maps (the code is open source),
   which keeps browser stack traces readable without uploading anything.
5. **GitHub secrets** for the maintenance workflow: `MAINTENANCE_URL`
   (`https://onsale-api.vercel.app/internal/maintenance`) and `MAINTENANCE_TOKEN`.
6. **Deploy** with `vercel deploy --prod` from the repository root, once linked to each
   project. Then check `https://onsale-api.vercel.app/readyz`, which should return
   `{"ok":true,"db":true,"redis":true}`.
7. **Make yourself an admin** (optional). Admins can reset the onsale and start the crowd
   simulator outside demo mode, entering their password each time. Sign up on the site, copy
   your user id from the account menu, then run, with the production database URLs in your
   environment:

   ```sh
   npm run grant-admin -w apps/api -- <your-user-id>
   ```

   It uses `DATABASE_URL_UNPOOLED` when set. It grants by id, never by email (emails aren't
   verified), and refuses guests. Sign out and back in to see the admin controls on Live
   ops. To remove the role: `UPDATE users SET role = 'user' WHERE id = '<id>'`; it takes
   effect on the next call.

## Staying inside the free limits

- **Upstash: 500K commands a month.** Upstash bills every `redis.call` inside a Lua
  script. A 300-buyer simulator run costs about 11.5K commands, so the live simulator is
  capped:
  - 300 buyers a run (`SIMULATOR_MAX_BOTS`),
  - one run per 5 minutes (`SIMULATOR_COOLDOWN_SEC`),
  - one run per UTC day (`SIMULATOR_RUNS_PER_DAY`).

  If the quota still runs out, Upstash refuses commands until the month resets. Nothing
  is charged.
- **Rate limiting stays out of Redis** on Vercel (`RATE_LIMIT_STORE=memory`). A shared
  Redis limiter would bill several commands on every request.
- **Redis is idle when the site is.** Admission happens only inside queue requests
  ([ADR 5](docs/adr/0005-request-driven-admission.md)), so no background loop spends
  commands.
- **Maintenance:** busy routes start it at most once per 30 s, and the scheduled workflow
  calls it every 15 minutes (`7,22,37,52 * * * *`). Actions minutes are free on a public
  repository; on a private one, run it hourly to stay inside the free 2,000 minutes.
- **Neon** suspends compute after a few idle minutes. The first request after that waits
  for a cold start of about a second.
- **Vercel Hobby:** functions run for at most 300 s. A simulator run stops itself at
  120 s.

## Running it yourself

`docker compose up` runs Postgres, Redis and the API. The image runs `node
dist/release.js` and then the server. Any host works the same way: run the release step
once per deploy, then start `node dist/server.js`. Long-running servers keep a 30-second
maintenance timer, and the simulator is uncapped unless you set the caps.

Behind a reverse proxy or load balancer, set `TRUST_PROXY` to the proxy's addresses (for
example `loopback, 10.0.0.0/8`), or `CLIENT_IP_HEADER` to the header your platform puts
the client address in. Otherwise every visitor has the proxy's address and shares one
rate limit; the API logs a warning the first time it sees `X-Forwarded-For` without
either setting.

## Optional: Stripe test mode

Set `PAYMENT_PROVIDER=stripe` and `STRIPE_SECRET_KEY=sk_test_…`. The API refuses to start
with a live key.

To settle orders the moment Stripe knows the outcome, add a webhook endpoint in the Stripe
dashboard (test mode) pointing at `https://<api>/webhooks/stripe`, subscribed to
`payment_intent.succeeded`, `payment_intent.payment_failed` and
`payment_intent.canceled`, and set its signing secret as `STRIPE_WEBHOOK_SECRET`. The
reconciler still settles anything a webhook misses.
