# Design: payments done properly

**Status:** accepted, to be built in plan items 3.2–3.9. Item 3.10's smaller fixes
(EVALSHA, queue ETA, cart expiry, web error handling) aren't payments work; they are
specified in the plan and only appear here in the test map.

## Summary

Checkout keeps its current order of operations: claim the idempotency key, verify the
holds, write the order, charge, settle. What changes is how much survives a failure. A
`payments` row records every attempt, so any instance can look a payment up by id. One
`transition()` function makes every status change atomic with its audit row and its
side-effect intent. Stripe webhooks settle orders as soon as Stripe knows the outcome,
and a Postgres outbox turns a paid order into signed tickets exactly once. The buyer
keeps a signed order token, so the confirmation page survives a refresh and can show
scannable tickets.

## 1. Where we are and what we want

Today, in [checkout.ts](../../apps/api/src/checkout/checkout.ts) and
[provider.ts](../../apps/api/src/payments/provider.ts):

- Checkout creates and confirms a PaymentIntent in one call (`confirm: true`) and writes
  the result to `orders.payment_ref`.
- The reconciler finds payments with Stripe Search. Search is eventually consistent, so
  it can miss a PaymentIntent created seconds ago.
- The mock provider keeps results in process memory. On serverless the reconciler often
  runs on a different instance, which has never heard of the payment.
- Status changes leave no history, nothing reacts to Stripe's own notifications, and
  there are no tickets.

Goals:

- Every status change is audited and atomic with the intent to run its side effects.
- Any instance can find a payment by id, without Search.
- Webhooks settle an order the moment Stripe knows; the reconciler stays as the
  guarantee.
- Tickets are issued exactly once and signed: the signature verifies offline, and single
  use is enforced in Postgres.
- The confirmation page loads from the server, so a refresh loses nothing.

Non-goals: refunds, partial captures, 3-D Secure, email delivery, multiple currencies,
and any change to the UI's look (session 5).

## 2. Order states and tables

Order states stay as they are:

```
pending ──► paid
   │
   └──────► failed
```

`pending → paid` and `pending → failed` are the only allowed changes. Nothing leaves
`paid` or `failed`, because refunds are out of scope.

Migration `002_payments.sql` adds:

| Table | Columns | Notes |
| --- | --- | --- |
| `payments` | `order_id uuid` PK, FK → orders, cascade; `provider text NOT NULL`; `provider_ref text UNIQUE` (nullable); `method text NOT NULL`; `status text NOT NULL CHECK (status IN ('created','confirming','succeeded','failed','canceled'))`; `amount_cents int NOT NULL`; `created_at`, `updated_at timestamptz NOT NULL DEFAULT now()` | One row per order. `status` is `created`, `confirming`, `succeeded`, `failed` or `canceled`. `provider_ref` is null only between the insert and the provider's create returning. `method` records what was attempted; the stateless mock also needs it. |
| `order_events` | `id bigserial` PK; `order_id uuid NOT NULL` FK, cascade; `from_status`, `to_status order_status NOT NULL`; `reason text`; `created_at timestamptz NOT NULL DEFAULT now()` | The audit trail: one row per successful transition. |
| `webhook_events` | `provider text`, `event_id text`, PK `(provider, event_id)`; `received_at timestamptz NOT NULL DEFAULT now()` | Dedupe for webhook deliveries. Kept across demo resets. |
| `outbox` | `id bigserial` PK; `topic text NOT NULL`; `aggregate_id uuid NOT NULL`; `payload jsonb NOT NULL`; `available_at timestamptz NOT NULL DEFAULT now()`; `attempts int NOT NULL DEFAULT 0`; `last_error text`; `processed_at timestamptz` | Side effects to run after commit. Partial index on `available_at WHERE processed_at IS NULL`. No FK to orders: the worker treats a missing order as done. |
| `tickets` | `id uuid` PK; `order_id uuid NOT NULL` FK, cascade; `seat_id uuid NOT NULL UNIQUE`; `code text NOT NULL UNIQUE`; `issued_at timestamptz NOT NULL DEFAULT now()`; `scanned_at timestamptz` | One ticket per sold seat. |

And changes:

- `order_seats`: `UNIQUE (seat_id)` replaces `UNIQUE (event_id, seat_id)`. Seat ids are
  globally unique, so the double-sale guard no longer depends on the caller passing the
  right event id.
- `orders`: `CHECK (total_cents = subtotal_cents + fees_cents)`. `payment_ref` is kept
  for one release and no longer written; every read moves to `payments.provider_ref`.

The demo reset deletes the event's orders (cascading to payments, order events and
tickets) and the outbox rows whose `aggregate_id` is one of those orders.
`SCHEMA_VERSION` becomes `002_payments.sql`; the release step applies it before the new
code serves, and the existing boot check refuses to run new code on the old schema.

## 3. One status-change function

```ts
transition(tx, orderId, from, to, { reason, paymentStatus }): Promise<Effects | null>
```

`paymentStatus` is `succeeded` for `paid`, and `failed` (declined) or `canceled` (we
canceled it) for `failed`. Inside the caller's transaction, `transition`:

1. `UPDATE orders SET status = $to, failure_reason = $reason, updated_at = now()
   WHERE id = $1 AND status = $from RETURNING event_id, session_id, totals`. No row means
   another path got there first: return `null` and write nothing else.
2. Sets `payments.status = $paymentStatus`.
3. Inserts an `order_events` row.
4. Inserts an outbox row: `order.paid` or `order.failed`.
5. Reads the seat ids: for `failed`, `DELETE FROM order_seats … RETURNING seat_id`, which
   also frees their unique slots; for `paid`, a plain select.
6. Returns `Effects`: `{ orderId, status, eventId, session, seatIds, totals, reason,
   paymentRef }`. Everything `settled()` needs comes from the database, so webhooks and
   order lookup, which know only an order id, can run it too.

**Rule: `transition` never commits and never touches Redis.** The outermost caller
commits, and only then runs the returned effects. A webhook whose transaction rolls
back therefore leaves Redis untouched.

The effects, run once by whoever won, form one shared `settled(effects)` step. Each part
runs on its own: a failure is caught and logged, and the next part still runs.

- Idempotency first, because it is in Postgres and must never be skipped: complete the
  key for the order with the full response body, 201 or 402, including the `orderToken`
  (section 7). A buyer who retries the original checkout request after a crash gets the
  real outcome instead of `409 request_in_progress`.
- Redis: for `paid`, mark the seats sold and release the buyer's shopping slot after a
  60 s grace; for `failed`, unmark the seats (the buyer keeps their holds and can try
  another card).
- Kick the outbox worker in the background (section 6).

If a Redis effect fails, Postgres is still correct: the sold set is rebuilt from
Postgres when its loaded flag lapses, and the unique constraint still blocks a second
sale. Every path that settles an order uses `transition` and `settled`: checkout, the
reconciler, webhooks and order lookup.

## 4. Charging

```
checkout tx: insert order, order_seats, payments(status=created)
      │
      ▼
create PaymentIntent (confirm: false, idempotency key order-<id>)
      │  save provider_ref
      ▼
UPDATE payments SET status='confirming'
 WHERE order_id=$1 AND status='created'  (and the order is still pending)
      │  0 rows → stop: someone else already settled or canceled it
      ▼
confirm PaymentIntent ──► transition(pending → paid | failed) or leave pending
```

Outcomes of confirm, as today:

- `succeeded` → paid.
- A card error, `requires_payment_method` or `canceled` → failed.
- `processing`, `requires_capture` or a network error → unknown. The order stays
  pending for the reconciler.

**Reconciler**, for each pending order older than 90 s, reading its `payments` row:

| Payment row | Action |
| --- | --- |
| `provider_ref` null | Replay `create` with the same idempotency key and identical parameters. Stripe returns the saved PaymentIntent (keys live at least 24 h, per Stripe's idempotent requests docs), so save the ref and continue. Assumption, tested with a stubbed client in 3.4: a replay may instead return the first attempt's saved 500, or 409 while it is still running; then wait for the next run. Past the 15-minute give-up, claim the payment (below) and fail the order: nothing confirms a PaymentIntent without its ref. |
| `created`, ref known | Confirm never started. **Claim it first:** `UPDATE payments SET status = 'canceled' WHERE order_id = $1 AND status = 'created'`. No row means checkout just won its own `created → confirming` update, so skip the order this run. With the claim held, cancel the PaymentIntent and fail the order: checkout's guarded update can no longer win, so no confirm can follow. |
| `confirming` | `retrieve(provider_ref)`, which is strongly consistent. `succeeded` → paid; `canceled` or `requires_payment_method` → failed; `requires_confirmation` (a crash between the `confirming` update and confirm) → cancel, and fail only if the cancel succeeds; `processing` or `requires_capture` → leave it. Past 15 minutes, cancel first, and fail only if the cancel succeeds. |

**Provider interface** changes from `charge` and `lookup(orderId)` to
`create`, `confirm`, `retrieve` and `cancel`, each taking the payment record.

**Mock provider** becomes stateless, so every instance gives the same answer:

- `create` returns `mock_pi_<orderId>`.
- `confirm` refuses a row that isn't `confirming`, then decides from the method:
  `pm_card_visa` succeeds, `pm_card_chargeDeclined` is declined, `pm_card_visa_slow`
  succeeds after 2.5 s.
- `retrieve` answers from the row alone: `created` → not confirmed, `confirming` → the
  method's result, terminal statuses → themselves.
- `cancel` sets the row to `canceled`, and throws if the row says `succeeded`.

One known difference: after a crash between setting `confirming` and calling confirm,
Stripe reports `requires_confirmation`, while the mock assumes confirm ran. Tests for
crash windows therefore use a stubbed Stripe client, not the mock.

## 5. Webhooks

`POST /webhooks/stripe` is registered only when `PAYMENT_PROVIDER=stripe` and
`STRIPE_WEBHOOK_SECRET` are set. The public demo uses the mock provider, so the route is
off there.

1. A route-scoped content-type parser keeps the raw body as a buffer.
   `stripe.webhooks.constructEvent(raw, signature, secret)` checks the signature with
   the default 300 s tolerance. A missing or bad signature returns 400.
2. In one transaction:
   - `INSERT INTO webhook_events … ON CONFLICT DO NOTHING`. A duplicate delivery stops
     here with 200.
   - Find the payment by `provider_ref = paymentIntent.id`, falling back to
     `metadata.orderId`. An unknown or reset order returns 200: nothing to do.
   - `payment_intent.succeeded` → `transition(pending → paid)`;
     `payment_intent.payment_failed` and `payment_intent.canceled` →
     `transition(pending → failed)`. A lost transition means the order was already
     settled: 200.
3. Commit, then run `settled()`. Any error before the commit rolls back, dedupe row
   included, and returns 500 so Stripe retries.

Races resolve themselves through the guarded update. If the webhook beats checkout,
checkout's own transition loses and it answers with what was recorded. An event that
arrives out of order (a failure after a success) loses because the order is no longer
pending.

The route skips the per-IP rate limiter: the signature is its protection.

## 6. Outbox worker

`drainOutbox({ limit: 20, aggregateId? })` claims rows with a lease instead of holding a
transaction open, so it works behind Neon's transaction pooler and inside short
serverless invocations:

```sql
UPDATE outbox
   SET available_at = now() + interval '60 seconds', attempts = attempts + 1
 WHERE id IN (SELECT id FROM outbox
               WHERE processed_at IS NULL AND attempts < 10 AND available_at <= now()
                 AND ($1::uuid IS NULL OR aggregate_id = $1)
               ORDER BY id
               FOR UPDATE SKIP LOCKED
               LIMIT 20)
RETURNING *;
```

A row another worker holds is skipped, and its lease lapses after 60 s if that worker
dies.

Handlers:

- `order.paid` inserts one ticket per seat with `ON CONFLICT (seat_id) DO NOTHING`, so a
  handler that runs twice still issues each ticket once.
- `order.failed` does nothing yet; it is recorded for the audit trail and a future
  email.

Success sets `processed_at`. A failure records `last_error` and sets `available_at` to
`now() + min(2^attempts seconds, 10 minutes)`. After 10 attempts the row is **parked**:
it stays unprocessed with its error, the worker logs it and increments
`outbox_parked_total`, and it is never retried automatically.

**Ticket codes** are `base64url(payload) + "." + base64url(signature)`. The payload is
`{"v":1,"t":ticketId,"o":orderId,"s":seatId,"e":eventId}` and the signature is Ed25519.
The private key comes from `TICKET_SIGNING_KEY` (base64 PKCS8), required outside
development and test like `ACCESS_TOKEN_SECRET`; the public key is derived at boot.
Ed25519 keeps the code short enough for a small QR code, unlike a JWT.

The worker runs right after a winning transition (in the background, so `waitUntil` on
Vercel) and in every maintenance run. With an empty outbox that costs one indexed query.

## 7. Order lookup

Checkout's 201 and 402 bodies gain an `orderToken`: HS256 with `ACCESS_TOKEN_SECRET`,
claims `{ kind: 'order', order: <id> }`, valid for 30 days. The distinct `kind` stops it
being used as an access pass or a queue token. The web app keeps it in localStorage,
keyed by order id.

`GET /orders/:id` with the order token as a Bearer token returns the order (status,
seats, totals, failure reason) and its tickets. A token for another order gets 403.

- **Pending for more than 90 s:** settle that one order inline, using the reconciler's
  per-order function, then answer. A per-order gate (`SET NX PX 10000` in Redis) allows
  one attempt per 10 s, and this path uses a short provider timeout (5 s, no retries),
  so a buyer refreshing in a loop can't pile up Stripe calls. If the gate is taken, the
  answer is `pending`.
- **Paid, tickets not issued yet:** drain the outbox for this order inline. If tickets
  still aren't there, answer `ticketsPending: true`; if its outbox row is parked, answer
  `ticketsFailed: true`.

The confirmation page loads from this endpoint and renders each ticket code as a QR
code with the `qrcode` package.

## 8. Entry check

`POST /tickets/verify { code, eventId }`:

1. Verify the signature with the public key. Invalid → 400.
2. The signed event isn't `eventId` → 409 `wrong_event`. A valid ticket for another
   night doesn't open this door.
3. `UPDATE tickets SET scanned_at = now() WHERE code = $1 AND scanned_at IS NULL`.
   One row → 200 with the seat. No row but the ticket exists → 409 `already_used`, with
   the first scan time. No such ticket (a valid signature for a reset order) → 404.

The route is rate limited. It is open in this demo; a real venue would authenticate its
scanner devices.

## 9. Failure cases

| What happens | Result |
| --- | --- |
| Crash after the order insert, before create | Pending order, payment `created`, no ref. The reconciler replays create, then cancels and fails it: confirm never ran. |
| Crash after create, before the ref is saved | The reconciler's replay returns the same PaymentIntent; continues as above. |
| Create's first attempt got a 500 | Every replay returns the saved 500. Past 15 minutes the order fails; no PaymentIntent can be confirmed without its ref. |
| Crash after the `confirming` update, before confirm | Stripe reports `requires_confirmation`; the reconciler cancels and fails the order once the cancel succeeds. |
| Crash after confirm, before the transition | Payment `confirming`. The webhook or the reconciler (`retrieve`) settles it, and `settled()` completes the idempotency key. |
| Webhook arrives before checkout's own transition | The webhook wins; checkout's transition loses and it reads the outcome. |
| Duplicate webhook | The dedupe insert conflicts: 200, nothing else. |
| Webhook for a reset order | No payment found: 200. |
| Out-of-order webhook (failed after succeeded) | The order is no longer pending; the transition loses. |
| Webhook transaction fails midway | Rolled back, dedupe row included; Redis untouched; Stripe retries. |
| Checkout and reconciler race | The guarded update picks one winner; only it runs `settled()`. |
| Reconciler and a slow checkout both act on a `created` payment | Both use a guarded update on `payments.status` from `created`: the reconciler to `canceled`, checkout to `confirming`. Exactly one wins. If the reconciler wins, checkout stops without confirming; if checkout wins, the reconciler skips the order and later sees it as `confirming`. |
| Ticket worker crashes mid-batch | The lease lapses after 60 s; tickets already written are skipped by `ON CONFLICT`. |
| A handler always fails | Backoff up to 10 minutes; parked after 10 attempts; logged and counted; the buyer sees `ticketsFailed`. |
| Redis down after commit | Postgres is correct; the sold set reloads from Postgres; the unique constraint blocks a second sale. |
| Demo reset with outbox rows in flight | The rows are deleted with the orders; a handler already running finds no order and marks the row done. |
| Buyer reads a stale pending order | Settled inline, at most once per 10 s per order. |
| Signing key rotated | Older tickets fail verification. Rotate only between events. |

## 10. Alternatives rejected

- **Webhooks only, no reconciler.** Webhooks can arrive late, be retried for days, or go
  missing while the endpoint is down or misconfigured, and the mock provider and local
  development have none. Webhooks are the fast path; the reconciler is the guarantee.
- **Kafka or another broker for side effects.** Extra infrastructure with no free tier
  that fits this deployment, and it would still need a transactional outbox to publish
  atomically with the status change. A Postgres outbox drained by the existing
  maintenance loop is enough at this volume.
- **Two-phase commit across Postgres, Redis and Stripe.** Stripe and Redis can't take
  part in two-phase commit, and holding locks across a network payment would stall the
  hot path. Idempotency keys, guarded transitions and reconciliation reach the same
  outcome without either.
- **Smaller choices:** Stripe Search for lookups (eventually consistent), process-memory
  mock state (wrong on serverless), JWT ticket codes (too long for a small QR code).

## 11. Cost

No new Redis commands on the hot paths: payments, the outbox and tickets live in
Postgres. The only Redis addition is the order-lookup gate, one command per stale
lookup. The outbox adds one indexed query to each maintenance run.

## 12. Test plan

Tests run against real Postgres and Redis unless marked "stubbed Stripe" (a fake
`Stripe` client passed to `StripePaymentProvider`).

| Item | Test file | Case |
| --- | --- | --- |
| 3.2 | `schema.test.ts` | A second `order_seats` row for the same seat in another order is rejected; an order whose total isn't subtotal plus fees is rejected. |
| 3.3 | `transition.test.ts` | An illegal change (`paid → failed`) is rejected and leaves no event row, no outbox row and no payment change. |
| 3.3 | `transition.test.ts` | A winning `pending → paid` writes the event, the outbox row and the payment status in one transaction; a rolled-back caller leaves none of them and runs no effects. |
| 3.4 | `stripe.test.ts` (stubbed Stripe) | A crash after create, before the `confirming` update: the reconciler claims the payment, cancels it and fails the order. |
| 3.4 | `stripe.test.ts` (stubbed Stripe) | A crash after the `confirming` update, before confirm: `retrieve` says `requires_confirmation`; the reconciler cancels and fails the order. A crash after a successful confirm: `retrieve` says `succeeded` and the order is paid. |
| 3.4 | `stripe.test.ts` (stubbed Stripe) | A crash before the ref is saved: the replayed create returns the same PaymentIntent. A replay that returns a saved 500 leaves the order pending until the give-up, then fails it. |
| 3.4 | `checkout.test.ts` | The reconciler's claim on a `created` payment makes checkout stop without confirming; checkout winning first makes the reconciler skip the order. |
| 3.4 | `checkout.test.ts` | With Redis failing after the commit, the order is still paid in Postgres, the idempotency key is completed, and a second checkout for the same seat gets 409 from the unique constraint. |
| 3.4 | `checkout.test.ts` | After a crash settled by another path, retrying the same Idempotency-Key replays the outcome with an `orderToken`. |
| 3.5 | `webhooks.test.ts` (real Postgres, signed with `generateTestHeaderString`) | A signed `payment_intent.succeeded` settles the order; a duplicate delivery does nothing; a bad signature returns 400; an event for an unknown order returns 200; a failure after a success loses. |
| 3.5 | `webhooks.test.ts` | A webhook that settles the order first makes checkout's own transition lose and answer with the recorded outcome. A failure injected after the transition rolls back the dedupe row and the order, leaves Redis untouched, and returns 500. |
| 3.6 | `outbox.test.ts` | Draining the same event twice issues the tickets once; a failing handler backs off and parks after 10 attempts; a reset mid-drain marks the row done. |
| 3.7 | `orders.test.ts` | Reading a stale pending order settles it; a second read within 10 s doesn't call the provider; another order's token gets 403. |
| 3.8 | Browser check | The confirmation page survives a refresh and shows a QR code per ticket. |
| 3.9 | `tickets.test.ts` | A second scan is rejected with the first scan time; a ticket for another event gets `wrong_event`; a forged code, or one signed with another key (a rotated key), gets 400. |
| 3.10 | `waitingRoom.test.ts`, `seatHolds.test.ts` | ETA uses the observed admission rate; `VERIFY_EXTEND` extends the cart's expiry together with its holds. |
