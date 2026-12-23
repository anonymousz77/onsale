# 6. Maintenance and the crowd simulator on serverless

**Status:** accepted

## Context

The API is deployed to Vercel Functions. A function runs while it handles a request and
can be suspended as soon as the response is sent. Three things relied on a process that
stays alive:

- **Maintenance** (settle orders stuck in `pending`, purge old idempotency keys, reset a
  sold-out demo) ran on a 30-second timer.
- **The crowd simulator** ran its bots on a 250 ms timer after `/simulate` returned.
- **Migrations and the demo seed** ran at boot, and boot happens on every cold start.

The free tiers add two constraints:

- Upstash Redis allows 500K commands a month, and bills every `redis.call` inside a Lua
  script. A measured 300-buyer simulator run costs about 11.5K commands.
- Postgres (Neon) is reached through a transaction pooler, where per-session `SET` and
  session advisory locks don't reliably apply. (This was first written for Supabase, which
  pools the same way; the deploy moved to Neon when the Supabase organization ran out of
  free projects.)

## Decision

- **Maintenance has three triggers**, all calling the same idempotent `runMaintenance()`,
  which takes a Redis lock so only one run happens at a time:
  1. Queue and checkout responses start it in the background (`waitUntil` from
     `@vercel/functions`; a plain promise elsewhere). An in-process check plus a Redis
     gate (`SET NX PX 30000`) limit this to one run per 30 seconds across all instances.
  2. `POST /internal/maintenance`, protected by a `MAINTENANCE_TOKEN` bearer.
  3. A scheduled GitHub Action calls that endpoint every 15 minutes (hourly while the
     repository was private, to stay inside the free Actions minutes).

  Long-running servers keep the timer (`MAINTENANCE_INTERVAL_MS`, 0 on Vercel).
- **`/simulate` runs its bots after the response**, held open by `waitUntil` and stopped
  after 120 s, well inside the 300 s `maxDuration`.
- **The live simulator is capped** to fit the Redis quota:
  - at most 300 bots a run,
  - one run per 5 minutes, which also means one at a time,
  - one run per UTC day.

  The worst case is about 345K commands a month, leaving the rest for real buyers. The
  check and the claim are one Lua script. A click on a sold-out onsale is refused before
  it uses up the day's run.
- **Releases, not boots, change the database.** `npm run release` (or `node
  dist/release.js`) migrates and seeds. It can use `MIGRATION_DATABASE_URL`, a direct or
  session connection, for the migration lock. Boot only checks that the schema is at
  `SCHEMA_VERSION`, and fails fast if it isn't.
- **Pooler-safe runtime SQL.** Behind a transaction pooler (`DATABASE_POOLER=transaction`,
  the Vercel default) the pool runs no per-session `SET`. The release step sets the
  statement and idle-in-transaction timeouts on the database role instead, and every
  connection the pooler opens for that role starts with them. Runtime code uses no named
  prepared statements and no session advisory locks; the maintenance lock is in Redis.
- **Small pools.** `PG_POOL_MAX` is 3 per function instance on Vercel, and
  `attachDatabasePool` closes idle connections before an instance is suspended.

## Consequences

- With no traffic and no schedule, maintenance would never run. The scheduled workflow
  bounds that gap: a charged order stuck in `pending` is settled within 15 minutes, and
  usually within 30 seconds, because the next buyer's request triggers it.
- The live demo can show one simulated sell-out a day. Locally and in self-hosted
  deployments the caps are off by default.
- A deploy whose release step failed doesn't serve traffic against an old schema. It
  refuses to boot, and says which command to run.
- Role-level timeouts apply to every client of that role, including ad hoc SQL sessions.
  Migrations lift the statement timeout per transaction (`SET LOCAL`).
