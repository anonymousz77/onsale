# 7. A Postgres outbox turns paid orders into tickets

**Status:** accepted

## Context

When a payment succeeds, the buyer needs tickets. Issuing them is a side effect of the
order turning `paid`, and that change can come from three places that race each other:
the checkout request, a Stripe webhook, and the reconciler settling an order that looked
stuck. Any of them may crash, time out or be suspended (a Vercel Function stops when its
response is sent).

Doing the work inline after the status change loses it when that request dies between
the commit and the insert. Doing it inside the same transaction makes every payment wait
on ticket signing, and the transaction can't call out safely. A message queue would be a
second system to run, pay for and keep consistent with Postgres.

The free Postgres tier (Neon) is reached through a transaction pooler, so a worker can't hold a
long transaction or a session lock while it works.

## Decision

- **The status change writes its own follow-up.** `transition()` moves the order
  (`pending → paid` or `pending → failed`) and inserts an `outbox` row (`order.paid` or
  `order.failed`) in the same transaction. Only the caller whose guarded `UPDATE` wins
  writes the row, so the row exists exactly when the order changed.
- **Workers claim rows with a lease, not a lock held open.** One `UPDATE … WHERE id IN
  (SELECT … FOR UPDATE SKIP LOCKED)` moves `available_at` 60 seconds ahead and bumps
  `attempts`, then commits. A worker that dies loses its rows after the lease; no
  transaction stays open across the work, so this runs behind the pooler.
- **Handlers are idempotent.** `order.paid` inserts one ticket per seat with
  `ON CONFLICT (seat_id) DO NOTHING`; running a row twice is harmless. A missing order
  counts as done (the demo reset deletes orders).
- **Failures back off, then park.** A failed row comes back after `min(2^attempts, 600)`
  seconds. After 10 attempts it is parked: kept with its last error, never retried
  automatically, and counted in `onsale_outbox_parked_total`.
- **Three things drain it.** The winning status change kicks a drain for its order in the
  background (`waitUntil` on Vercel); every maintenance run drains up to 20 rows; and
  `GET /orders/:id` drains that order's rows inline when tickets are missing, so a buyer
  who refreshes never waits on a lost background task.
- **Tickets are signed, not looked up.** Each code is a payload plus an Ed25519 signature
  (`TICKET_SIGNING_KEY`), so a scanner can reject a forged code without a database. The
  door check (`POST /tickets/verify`) still uses Postgres to let each ticket in once.

## Consequences

- No ticket is lost to a crash: the row commits with the payment, and someone drains it.
- A ticket can arrive a moment after the payment. The order page says "Your tickets are
  on their way" and polls until they do.
- A parked row needs a person. The metric makes it visible; the order page tells the
  buyer their tickets failed and to contact support.
- The outbox table grows by one row per settled order. Processed rows are small and are
  removed with their orders when the demo resets.
- Adding another side effect (an email, a webhook to a partner) is a new topic and a new
  idempotent handler, with the same delivery guarantees.
