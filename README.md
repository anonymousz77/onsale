# Onsale

**A ticket onsale engine built for the moment 2,000 people want the same 700 seats.**

A virtual waiting room, all-or-nothing seat holds and idempotent checkout, with a
database guarantee that no seat is ever sold twice. Load-tested with k6 and audited
against Postgres after every run.

[![CI](https://github.com/anonymousz77/onsale/actions/workflows/ci.yml/badge.svg)](https://github.com/anonymousz77/onsale/actions/workflows/ci.yml)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)

<p align="center">
  <img src="docs/screenshots/event.png" alt="The Midnight Signal sale page: a 3D arena under flag bunting, the event title, and a card with tickets sold, the price from, and a Get in line button" width="860">
</p>

Built on [Tariq Ali's MIT-licensed onsale](https://github.com/Tariqali13/onsale) and
extended from there; see [What I changed](#what-i-changed).

## Why this exists

A big ticket onsale means thousands of tickets gone in minutes while thousands more
people wait in a queue. This project works through the core problems of that moment in
the open, with the trade-offs written down:

- **Fairness under a thundering herd.** Everyone arrives at 10:00:00. Who gets in first,
  and how do you protect the rest of the system while they wait?
- **Inventory correctness.** Two people click the same seat in the same millisecond.
  Exactly one gets it, and a group booking gets all of its seats or none of them.
- **Money correctness.** A buyer double-clicks Pay, or their train enters a tunnel
  mid-request. They are charged once, and the system still knows what happened.

## Results

From [`load/`](load/README.md): 2,000 buyers and 2,000 landing-page browsers at once, 696
seats, one API process on a 2 vCPU GitHub Actions runner shared with Postgres, Redis and the
load generator itself. Same workflow before and after this fork's changes:

| | Before ([run](https://github.com/anonymousz77/onsale/actions/runs/50652434481)) | After ([run](https://github.com/anonymousz77/onsale/actions/runs/51322267514)) |
| --- | --- | --- |
| Seats sold | 687 / 696 | **696 / 696** |
| Seats sold more than once | 0 | **0** (audited in Postgres after the run) |
| People with more than 8 seats | (no limit) | **0** |
| Unexpected errors | 0 of 80,973 requests | **0** of 116,260 requests |
| Checkout p95 | 47.3 s | **5.17 s** |
| `/stats` p95 | 10.7 s | **706 ms** |
| Time in the waiting room, p95 | 41.5 s | **26.1 s** |
| Throughput | 731 req/s | 1,025 req/s |

CI repeats a smaller version of this test on every push and fails the build if the
audit finds a single double-sold seat.

## How it works

```mermaid
flowchart LR
    B[Buyer] -->|guest or sign in| U[User token<br/>Ed25519, stateless]
    B -->|join / poll, one place per user| Q
    subgraph Redis
      Q[Waiting room<br/>sorted set + heartbeats]
      A[Active shoppers<br/>bounded set]
      H[Seat holds<br/>keys with TTL]
      S[Sold set]
    end
    Q -->|N per second,<br/>admitted by the polls themselves| A
    B -->|hold seats| H
    B -->|pay| C[Checkout]
    C -->|1 claim key| I[(Idempotency keys)]
    C -->|2 per-person total, CHECK ≤ 8<br/>3 insert order + seats| P[(Postgres<br/>UNIQUE seat_id)]
    C -->|4 create, save ref, confirm| PSP[Payment provider]
    W[Webhooks] -->|settle| P
    R[Reconciler] -->|settle pending orders| PSP
    C -->|5 mark sold| S
    P -->|outbox row with the paid order| T[Ticket worker<br/>signed QR codes]
```

**1. Waiting room.** Buyers join a Redis sorted set scored by arrival time and get a
signed queue token, so nobody can pick or borrow someone else's place. There is no
background admitter: every queue poll runs one Lua script that, once per second per
event, moves up to `ADMIT_RATE_PER_SEC` buyers into a bounded active set. Any number of
API instances, including serverless ones, can serve polls without double-admitting, and
an idle site costs nothing. Everything downstream is sized for `MAX_ACTIVE_SESSIONS`,
not for total demand. Polling doubles as a heartbeat: people who close the tab are
skipped rather than admitted, and an admitted buyer who never picks up their pass loses
the slot after 30 seconds.

**2. Seat holds.** A Lua script checks every requested seat and takes all of them, or
none, in one atomic step. Holds are keys with a TTL, so abandoned carts release
themselves with no cleanup job. All keys for an event share a `{eventId}` hash tag, so
the scripts stay valid on Redis Cluster.

**3. Checkout.** Ordered so that money and inventory can't disagree:

1. Claim the `Idempotency-Key`. A retry with the same key replays the stored response.
2. Verify the holds and extend them so they can't expire mid-payment.
3. In one transaction, add the seats to the buyer's per-person total (a `CHECK` refuses
   a ninth seat) and insert the order and its seats. `UNIQUE (seat_id)` is the last line
   of defence: even if Redis were wrong, Postgres rejects a second sale.
4. Create the payment without charging, save its reference on the order, then confirm
   it, using the order id as the provider's idempotency key.
5. Mark the order paid (seats become sold, a ticket job is queued in the same
   transaction) or failed (the seats go back to the buyer's allowance; they keep their
   hold and can try another card).

If the process dies between 3 and 5, a **reconciler** asks the payment provider what
actually happened and converges the order, and the client's retried request then
replays the settled result.

**4. Seat map at scale.** The catalog (section, row, number, price) never changes during
an onsale, so it is served once with cache headers. Live state is a separate string with
one character per seat (`a`, `h`, `s`), built from a shared 250 ms snapshot. Redis load
stays flat no matter how many people are looking at the map.

**5. Accounts and the 8-seat limit.** Joining creates a guest in one click, with no
database write until they buy; signing up later keeps their place and their orders. The
queue session is the user id, so a person has one place in line however many tabs they
open. Postgres caps each person at 8 seats per event: checkout's transaction upserts a
per-person total under a `CHECK`, so two tabs paying at once can't get past it.

More detail, including what would change for a real deployment, is in
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Key decisions are recorded as
[ADRs](docs/adr).

## Proving it

The integration tests run against real Postgres and Redis, because mocks would hide
exactly the behaviour worth testing:

- 300 concurrent buyers fighting over 40 seats: every seat sold exactly once.
- 200 concurrent hold attempts on the same pair of seats: exactly one succeeds.
- **Redis deliberately broken** so every hold check passes: 20 concurrent checkouts for
  one seat produce one sale and 19 clean `409`s from the database constraint.
- A payment that succeeds but whose response is lost: the order stays `pending`,
  retries get `409` instead of a second charge, the reconciler settles it, and the
  retry then replays `201`.
- Waiting-room fairness, capacity limits, ghost skipping, claim windows, and that 50
  concurrent polls inside one tick admit exactly one batch.
- A late status change (a reconciler racing a checkout) never undoes a paid order, a
  payment still `processing` at the bank keeps its order pending instead of failing it,
  and a stuck order is settled even when nobody is using the site.

- Two orders by one person that together pass 8 seats, at the same moment: exactly one
  goes through. A second tab gets the same place in line, not a new one.
- A Playwright test drives the whole journey in a real browser on every push: continue
  as a guest, queue, hold seats, double-click Pay, see the tickets, find them in My
  tickets.

```bash
npm test          # 168 API integration tests + 32 web unit tests
npm run e2e -w @onsale/web   # the browser journey (needs local Postgres and Redis)
```

## Try it

Live demo: **[onsale-live.vercel.app](https://onsale-live.vercel.app)** (API docs at
[onsale-api.vercel.app/docs](https://onsale-api.vercel.app/docs)). It runs on free plans
(Vercel, Neon, Upstash); [DEPLOY.md](DEPLOY.md) explains the setup and its limits.

Open the **Live ops** page, release 300 simulated buyers, then join the queue yourself
and compete with them for seats. You buy as a guest; create an account from the menu at
the top to keep your tickets on any device. To stay inside the free Redis quota the crowd can be
released once a day. The test cards cover a decline and a slow network, so
you can double-click Pay and watch it charge once.

| | |
| --- | --- |
| ![The line: your figure in the crowd beside the arena, and a yellow cloth with 38 in line, the wait and the seats left](docs/screenshots/queue.png) | ![Paying: two held seats in Section 202 shown as yellow flags in the arena, the hold clock at 04:57, test cards and the Pay button](docs/screenshots/seat-map.png) |
| ![Live ops: the arena beside live counts for the line, the floor, the till and the crowd, a seats-sold-twice card at zero, and the release slider](docs/screenshots/live-ops.png) | ![Your order with the house lights down: a spotlight on your row and one ticket per seat with signal flags and a QR code](docs/screenshots/ticket.png) |

### Run locally

Needs Node 22+, Postgres and Redis. The quickest way to get both is Docker:

```bash
docker compose up -d postgres redis
npm install
npm run dev              # API on :4000 (OpenAPI docs at /docs), web on :5173
```

**Using your own Postgres and Redis instead** (e.g. Postgres.app and
`brew install redis && brew services start redis` on macOS): copy `.env.example` to
`.env` and set `DATABASE_URL` to your own username and password. The API reads `.env`
from the repo root or `apps/api/`, creates the database if it doesn't exist yet, and if
Postgres or Redis can't be reached it says which one and how to fix it.

`npm test` uses a separate `onsale_test` database and Redis db 15; override them with
`TEST_DATABASE_URL` and `TEST_REDIS_URL`.

Add Prometheus and a pre-built Grafana dashboard with
`docker compose --profile observability up`.

## What I changed

Work on top of the original project, newest last. Each item is its own commit with a test.

- Moved the project to its own repository, kept the full upstream history, and pointed
  CI at it.
- Added landing-page traffic (event page plus `/stats` polling) to the k6 spike and a
  manually triggered **Load test** workflow that runs 2,000 buyers and 2,000 landing
  browsers on a fresh runner, audits sales and uploads the results. The baseline run
  showed landing-page polling starving checkout (checkout p95 47 s), which later work
  targets.
- **Rejoining buyers:** a buyer who left or bought and then queued again got only the
  30-second claim window instead of the full 10 minutes, and a lapsed pass still counted
  as "active". Both fixed in the Lua scripts.
- **Guarded order changes:** an order now changes status only from `pending`, and only
  the winner of that change touches seats, the sold set and the tickets count. A failure
  arriving after a payment no longer deletes a paid order's seats, and checkout answers
  with whatever was actually recorded. The reconciler runs one at a time across
  instances (a Redis lock, not a Postgres advisory lock, so it works behind a
  transaction pooler).
- **No stuck idempotency keys:** the order, its seats and the key's link to the order
  commit in one transaction, so a failure can't leave a key blocking retries for 24 h.
- **Stripe outcomes:** `processing` and `requires_capture` are treated as unknown (the
  order stays pending) instead of as declines, and before giving up on an unconfirmed
  payment the reconciler cancels it, so it can never succeed after the order is failed.
- **Health checks that fail:** `/health` and `/readyz` return 503 when Postgres or
  Redis is down; `/livez` is the liveness check the Docker image uses.
- **Maintenance on quiet sites:** settling stuck orders and purging old keys used to
  stop whenever there was no buyer traffic. It now runs whenever stale orders exist.
- **Timeouts everywhere:** Postgres connect, statement and idle-in-transaction
  timeouts (set per connection, or on the database role behind a transaction pooler), Redis
  command and connect timeouts, Stripe request timeout and retries, and a shutdown
  deadline, all configurable. Shutdown drains HTTP requests while background work stops,
  and a charged order is retried briefly before it is left to the reconciler.
- **Windows and concurrent boots:** `npm run migrate` and `npm run seed` silently did
  nothing on Windows; they now run (and read `.env` like the server). Seeding is one
  transaction with `ON CONFLICT`, so instances booting together create one event.
- **Signed queue tickets:** the server picks every queue session id and hands it back
  inside a signed, event-scoped queue token. Before, a client could choose any session
  id and poll, rejoin or steal a place under it.
- **Safe defaults:** demo features (crowd simulator, visitor resets) are off unless
  `DEMO_MODE=true`; the token secret is required outside development; `/metrics` needs
  a token; admin checks compare in constant time; security headers on the API (helmet)
  and the web app (a strict Content-Security-Policy).
- **Unknown events and bounded caches:** an unknown event id is a 404 before anything is
  cached or written to Redis, and every in-memory cache has a size limit.
- **Cheap polling:** `/stats` is one shared snapshot per second and cached at the CDN;
  the landing page polls every 5 s, and Live ops every second only while something is
  happening.
- **Dependencies:** upgraded past every known advisory, audited in CI, kept current by
  Dependabot. Node 22 is required.
- **Serverless-ready:** admission runs inside queue requests instead of a
  leader-elected loop; maintenance is started by traffic (in `waitUntil`) and by an
  15-minute GitHub Actions schedule; migrations moved to a release step and the server
  refuses to start on an outdated schema; database timeouts are set on the role so they
  hold behind a transaction pooler; the crowd simulator is capped per run and per day.
- **Deployed on Vercel**, with Postgres on Neon and Redis on Upstash, all on free plans. A test boots the
  compiled app the way Vercel's runtime loads it (one Fastify entry file, no `require()` of
  ES modules, `listen()` not awaited), after each of those broke the first deploy.
- **Payments done properly** ([design](docs/design/payments.md)): checkout records the
  order and its seats before any money moves, then creates the payment, saves its
  reference and only then confirms it, so a buyer is never charged for seats they didn't
  get and a crash at any step leaves an order the reconciler can finish. Stripe webhooks are signature-checked and deduplicated, and
  settle orders that a dropped connection left pending.
- **Tickets that can't be lost or forged** ([ADR 7](docs/adr/0007-postgres-outbox-for-tickets.md)):
  a paid order writes an outbox row in the same transaction, and a worker turns it into
  Ed25519-signed ticket codes, retrying with backoff and parking what keeps failing.
- **An order page that survives a refresh:** checkout returns a signed order token, kept
  in the browser; `/orders/:id` reads the order from the server, settles a stuck payment
  on the spot, and shows one QR code per ticket.
- **Door check:** `POST /tickets/verify` admits a genuine ticket for tonight's event
  once, then answers "already used" with the time of the first scan. A ticket for another
  night names that event and its date.
- **No made-up numbers on screen:** `GET /events/:id` carries the real `rules` (hold time,
  shopping time, seats per person, let-in rate); a place in line carries the measured
  `letInPerSec`; `/stats` gives the running crowd's size (`simulator.runTotal`) and when
  the next one may start (`simulator.nextRunAt`); an order says which test card paid.
- **Smaller fixes:** Lua scripts are sent by hash (EVALSHA); the seat map stops asking
  Redis about the sold set on every read; the queue estimate follows the rate people are
  actually let in once the store is full; checkout extends the cart with its holds; a
  crashed screen shows an error page instead of a blank one.
- **Accounts** ([design](docs/design/accounts.md), [ADR 8](docs/adr/0008-built-in-accounts-and-a-postgres-purchase-limit.md)):
  stateless guests, sign-up and sign-in with Ed25519-signed tokens, refresh and "sign out
  everywhere", a lockout after repeated failed sign-ins, and a 401 for any forged or
  expired token. Signing up keeps the guest's place in line and orders.
- **One place in line per person:** the queue session is the user id, so extra tabs get
  the same place. Orders are recorded against their buyer, `GET /me/orders` lists them,
  and an order opens for its owner on any device.
- **At most 8 seats per person per event**, enforced by a Postgres `CHECK` at checkout
  and by the cart; a failed order gives its seats back. The post-load-test audit checks
  it too.
- **Sign in, sign up and My tickets pages** and an account menu, reusing the existing
  styles.
- **Admin role:** admins reset the onsale and run the crowd simulator outside demo mode,
  entering their password each time; the role is read from Postgres on every call and
  granted by user id.
- **Error monitoring:** Sentry on the API and the web app, with low-rate tracing; request
  bodies, cookies and auth headers are never sent.
- **A browser test of the whole journey** (Playwright) runs in CI next to the 600-buyer
  oversell audit.
- **A redesign around one arena:** every page is a place in the same three.js arena, and each
  state of the sale flies the real signal flag for it. The line, the seats, paying, your order
  and Live ops all draw live data on the 3D scene, and every page also works without 3D. Seven
  interactions (squash toggle, hold to confirm, magnetic buttons, gliding tabs, button to
  progress bar, menus that open from where you clicked, search that expands) work by mouse,
  keyboard and touch, and are tested that way in a real browser.

## Stack

| | |
| --- | --- |
| API | Node.js 22, TypeScript (strict), Fastify 5, Zod, OpenAPI |
| Data | PostgreSQL 16, Redis 7 (Lua scripts) |
| Payments | Provider interface with a deterministic mock and Stripe PaymentIntents (test mode only) |
| Web | React 19, React Router, TanStack Query, a three.js arena showing live seat state (with a flat fallback where WebGL can't run), unstyled Base UI parts for menus and dialogs, hand-written CSS |
| Auth | Built in: stateless guests, Ed25519 JWTs (jose), scrypt passwords |
| Quality | Vitest against real services, Playwright, k6, GitHub Actions, Prometheus metrics, Grafana, Sentry |
| Deploy | Vercel (API function and web), Neon, Upstash, GitHub Actions schedule; Docker for self-hosting |

## Project layout

```
apps/api/src
  auth/        guests, accounts, user tokens, passwords, the admin grant
  queue/       waiting room, request-driven admission, queue tokens and access passes
  holds/       atomic seat holds (Lua)
  checkout/    checkout flow, idempotency, pricing, reconciler
  payments/    provider interface, mock and Stripe implementations, webhooks
  outbox/      transactional outbox worker that issues tickets
  tickets/     Ed25519 ticket codes and the door check
  orders/      order lookup for the confirmation page and My tickets
  events/      catalog, seat-map snapshot cache, demo reset
  sim/         crowd simulator for the live demo
apps/web/src   React client
apps/web/e2e   Playwright browser journey
load/          k6 scenario and recorded results
docs/          architecture notes and ADRs
infra/         Prometheus and Grafana provisioning
```

---

Based on [onsale](https://github.com/Tariqali13/onsale) by [Tariq Ali](https://tariqali.dev)
(MIT). Extended by Lakshya Jain. The band, venue and payments are fictional.
