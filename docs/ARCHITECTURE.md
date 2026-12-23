# Architecture

This document explains how Onsale behaves under load and failure, and where the
design would change for a production onsale.

## Responsibilities

| Store | Holds | Why there |
| --- | --- | --- |
| **Postgres** | Events, seats, users, orders, order seats, payments, tickets, per-person purchase totals, idempotency keys, the outbox | System of record. Anything involving money, and the final answer on who owns a seat and how many seats a person has bought. |
| **Redis** | Queue, active shoppers, heartbeats, seat holds, sold-seat set | Fast, expiring, high-churn state. All of it can be rebuilt or safely lost. |

Redis is never the only thing standing between a buyer and a double sale. If Redis
were flushed mid-onsale: queue positions and carts would be lost (buyers re-queue), the
sold set is rebuilt from Postgres on the next read, and any checkout racing for a seat
that is already sold hits the `UNIQUE (seat_id)` constraint.

## Request path budget

Every hot path costs a small, fixed number of Redis commands that doesn't grow with the
size of the queue or the venue. The counts below are measured, not estimated
(`INFO stats` before and after each request against a local Redis). They count each
`redis.call` inside a Lua script, because that is how Upstash bills.

| Request | Redis commands | What they are |
| --- | --- | --- |
| Queue poll, still waiting | 9 | admission gate (2), position script (5), sold-out check (2) |
| Queue poll, admission tick due | 12 | as above, plus the tick: expire lapsed shoppers, count free slots, admit |
| Queue poll, admitted | 5 | admission gate (2), claim script (3); returns the access pass |
| Join the queue | 15 | join script (5), admission gate and tick (5), position script (5); more when it admits at once or starts maintenance |
| Buyer's cart | 3 | active-slot check, cart members, hold expiry |
| Seat availability | 3 per 250 ms at most | sold set and holds, read into a snapshot shared by every request |
| Seat map | 0 | built once per instance and cached |
| Hold 2 seats | 14 | active-slot check, sold-set check, one script touching only the requested seats and the buyer's old cart |
| Checkout | 12 | active-slot check, a script that extends the holds while payment runs, a script that marks the seats sold and releases the holds |
| Stats | 8 per second at most | one shared snapshot per second per instance (queue, sales, seat states, running crowd), also cached at the CDN for 1 s |
| Event details | 0 | cached in memory for 60 s and at the CDN for 30 s |

A waiting buyer polls every 2 s (about 4.5 commands a second) and a shopping buyer
refreshes their cart every 1.5 s (about 2 a second); availability is shared.

Checkout is the only path that touches Postgres per request, and it is protected by
the waiting room: at most `MAX_ACTIVE_SESSIONS` people can be in it at once.

## Waiting room

- **One place per person.** Joining needs a user token (a guest is created on the first
  click, see Accounts below), and the queue session id is the user id. Every tab a person
  opens gets the same place, and a second account is the only way to stand in line twice.
- **Queue ticket.** Joining returns a signed queue token (HS256, scoped to one event)
  holding that id. Polls present it as a Bearer token, so nobody can borrow another
  buyer's place.
- **Ordering.** A sorted set scored by arrival time. Joining again is idempotent and
  keeps your place.
- **Admission.** There is no background loop. Every join and queue poll calls one Lua
  script that admits a batch only if a 1 s tick is due (a `lastAdmitAt` key per event),
  so concurrent instances can't double-admit and an idle site spends nothing. After a
  quiet gap the batch covers the missed time, capped at 5 s, so the rate stays smooth.
  See [ADR 5](adr/0005-request-driven-admission.md).
- **Capacity.** Admission computes free capacity (`maxActive − active`) and the batch
  size from the configured rate, atomically in Lua.
- **Ghosts.** A buyer who closes the tab must not take a slot from someone who is still
  there. Polling refreshes a 20 s heartbeat; admission drops sessions whose heartbeat
  lapsed. Admitted sessions get a 30 s claim window that becomes the full access window
  only when they poll and receive their pass. Load testing showed why: without this, the
  last 1,300 buyers in line waited minutes behind abandoned slots.
- **Sold out.** Once every seat is sold, waiting buyers are told immediately.

## Access passes

Once admitted, a buyer receives a short-lived HS256 JWT scoped to one event. Protected
routes verify it statelessly and then confirm the session is still in the active set,
so expiry and early release take effect immediately. A buyer who leaves (or completes a
purchase) gives their slot to the next person in line; after a purchase the pass stays
valid for 60 seconds so a lost response can still be retried and replayed.

## Seat holds

`PUT /cart` replaces the buyer's cart with exactly the requested seats:

1. For every requested seat: fail if it is sold, or held by someone else.
2. Release seats from the previous cart that are no longer wanted.
3. Set each requested seat's hold key (`PX` = hold TTL) and record the cart.

All of this happens inside one Lua script, so no other request can observe or
interleave with a half-applied cart.

## Checkout and idempotency

The idempotency record has three states: absent, `in_progress`, `completed`.

| Situation | Response |
| --- | --- |
| New key | Process the request |
| Same key, same body, completed | Replay the stored status and body |
| Same key, same body, still running | `409 request_in_progress` |
| Same key, different body | `422 idempotency_key_reused` |
| Failed before anything irreversible | Key deleted, so the client may retry |
| Failed after the order was created, outcome unknown | Key stays `in_progress`; the reconciler settles the order and completes the key |

The request hash covers what the client sent (event, seats, payment method), not server
state, so a retry after success still matches.

Payments (a `payments` table, one audited status-change function, Stripe webhooks, an
outbox and signed tickets) are described in [design/payments.md](design/payments.md).

## Accounts

Designed in [design/accounts.md](design/accounts.md); see [ADR 8](adr/0008-built-in-accounts-and-a-postgres-purchase-limit.md).

- **Guests cost nothing.** `POST /auth/guest` signs a random uuid into an access token
  (15 minutes) and a refresh token (30 days) and touches no database. The `users` row is
  written on the guest's first order.
- **Accounts** are built in: email and password (scrypt), Ed25519-signed tokens checked
  statelessly on every request, and a `token_version` that "sign out everywhere" bumps.
  Signing up upgrades the guest in place, keeping their id, their place in line and
  their orders; signing in to an existing account moves the guest's orders across.
- **Orders belong to a user.** `GET /me/orders` lists them, and `GET /orders/:id` opens
  for the order token saved at checkout or for the owner's user token.
- **Failed sign-ins** are counted per email and IP in Redis: five within 15 minutes and
  that pair is locked out until the window passes.
- **Admins** can reset the onsale and start the crowd simulator outside the demo. The
  role is read from Postgres on every call and the password is required again, so a
  stolen access token alone can't wipe sales. `ADMIN_TOKEN` still works for scripts.

## The 8-seat limit

At most 8 seats per person per event, enforced by Postgres, not by the client:

- Checkout's transaction first upserts the buyer's row in `event_purchase_totals`, adding
  the order's seats. The row lock makes two orders by one person run one after the other,
  and the `CHECK (seats BETWEEN 0 AND 8)` refuses the one that would pass the limit with
  `409 limit_reached` and how many are left. No payment is attempted.
- A failed order gives its seats back inside the same guarded status change that frees
  its seats, taking the totals lock first so lock order matches checkout.
- The cart refuses to hold more seats than the allowance, and `GET /cart` returns it, so
  nobody holds seats they could never pay for.
- `verify:sales` checks after every load test that nobody has more than 8 paid seats and
  that every total matches its orders.

## Pricing

All amounts are integer cents. Fees are computed per ticket (12% service fee rounded
half up, plus a flat facility fee), so the all-in price shown on each seat sums exactly
to the order total. `verify:sales` re-prices every paid order after a load test.

## Observability

- Prometheus metrics: request latency by route and status, queue joins and admissions,
  hold outcomes, checkout outcomes and duration, tickets sold, Node.js runtime.
- A provisioned Grafana dashboard (`docker compose --profile observability up`).
- A `/stats` endpoint that powers the public Live ops page, including an oversell check
  computed in Postgres.
- Structured logs with request ids; authorization headers are redacted.
- Sentry for the API and the web app when a DSN is set: unexpected 500s, failed
  background work and browser crashes, plus 5% of requests traced. Request bodies,
  cookies and auth headers are never sent.

## Maintenance

Maintenance settles stuck orders, purges old idempotency keys and, in demo mode, resets
a sold-out event. Nothing runs it on a timer in serverless:

- Queue joins, queue polls and checkouts start it after responding, at most once per
  30 s across all instances (an in-process gate, then `SET NX PX 30000` in Redis). On
  Vercel it runs inside `waitUntil`, so the response isn't delayed.
- A GitHub Actions schedule calls `POST /internal/maintenance` (Bearer
  `MAINTENANCE_TOKEN`) every 15 minutes, so a charged order is settled even on a quiet site.
- A long-running server (Docker, local dev) keeps a 30 s timer instead.

See [ADR 6](adr/0006-serverless-maintenance.md).

## Running on free tiers

The public demo runs on Vercel (API function and web), Neon (Postgres) and Upstash
(Redis), all on free plans. Upstash allows 500K commands a month, which shapes a few
choices:

- **Nothing spends commands while the site is idle.** No admission loop, no lock
  renewals, no maintenance timer.
- **The crowd simulator is capped**: 300 buyers a run, one run per 5 minutes and one per
  day. A 300-buyer run costs about 11.5K commands. A run lives in the function instance that
  started it, so it is also recorded in Redis (`q:{event}:crowd`): any instance can show
  it on Live ops, refuse a second run, or stop it with a reset.
- **Rate limiting uses an in-memory store** (`RATE_LIMIT_STORE=memory`, the Vercel
  default). Limits apply per function instance, which is enough for a demo and saves
  several commands per request.
- **Live ops polls every second only while something is happening**, and every 5 s
  otherwise.
- **Postgres goes through Neon's transaction pooler** with a pool of 3 per instance.
  Statement timeouts are set on the database role by the release step, because a
  transaction pooler drops per-session settings.

## What would change for a real onsale

- **Queue in front of the origin.** Run the waiting room at the CDN edge (e.g. a Worker
  plus a durable store) so queued buyers never reach the API at all.
- **Pre-onsale randomisation.** People who arrive before the onsale opens would be
  shuffled at open time rather than ordered by arrival, so refreshing at 9:59:59 doesn't
  beat someone who waited patiently since 9:30.
- **Bot defence.** Proof-of-work or a CAPTCHA at queue entry and device fingerprinting.
  Guests are free to create, so the per-person limit binds accounts and patient people,
  not a determined bot; verified emails or phone numbers would make it bind harder.
- **Sharding by event.** Hash tags already keep each event's keys together; a large
  operator would shard Redis by event; request-driven admission already works per event.
- **More outbox consumers.** Tickets already come from a transactional outbox; ticket
  emails and analytics would be further consumers of the same rows.
- **Verified identities.** Email verification and password reset, which the demo skips
  because it sends no email.
