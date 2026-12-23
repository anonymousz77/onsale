# 8. Built-in accounts with stateless guests, and a purchase limit Postgres enforces

**Status:** accepted

## Context

Until now a buyer was a random session id in a queue token. Anyone could open ten tabs
and stand in line ten times, nothing stopped one person buying every seat, tickets lived
only in the browser that bought them, and "admin" meant a shared token.

The demo must stay one click to join: forcing a sign-up before the queue would make the
public demo worse. Everything runs on free tiers. The Supabase organization was already
at its two free projects. Neon Auth has no anonymous sign-in, and its session is a
cross-site cookie between two Vercel domains, which browsers increasingly block.

## Decision

- **Built-in auth behind an interface.** An `AuthProvider` (guest, sign up, sign in,
  refresh, sign out everywhere, verify) with one implementation on Postgres and Redis.
  The queue, cart and checkout see only a user id, so a managed provider can replace it.
- **Guests are stateless.** A guest is a random uuid inside signed tokens; no row is
  written until the guest places an order. Creating guests costs no database work, so the
  load test can create one per virtual buyer.
- **Tokens:** Ed25519-signed access tokens (15 minutes) verified without a lookup, and
  refresh tokens (30 days) carrying `users.token_version`, which "sign out everywhere"
  bumps. Bearer headers, not cookies, because the web app and API are on different
  domains. Passwords use scrypt.
- **The queue session is the user id.** One place in line per person across every tab.
  Queue tokens and access passes moved to new audiences (`:v2`), so tokens from before
  are refused rather than reinterpreted.
- **The 8-seat limit lives in Postgres.** `event_purchase_totals` has a
  `CHECK (seats BETWEEN 0 AND 8)`. Checkout upserts it first in its transaction, which
  both serializes one person's orders and refuses the order that would pass the limit;
  a failed order subtracts its seats in the same guarded status change that frees them.
  The cart checks the allowance too, but only as a courtesy.
- **Admins** are a role in Postgres, read on every admin call, with the password
  required again on destructive calls. The role is granted by user id from a script,
  never by email, because emails are not verified.

## Consequences

- One click still gets a buyer into the queue, and signing up later keeps their place
  and their orders (the guest is upgraded in place).
- The limit holds under concurrency without a lock service: the database refuses the
  ninth seat even if two tabs pay at the same moment.
- Guests are free, so a determined bot can still create many identities; the limit
  binds people, not scripts. Verified emails or phone numbers, or bot defence at queue
  entry, would close that gap.
- No email is sent, so there is no verification and no password reset. Losing the
  password of an account means losing access to it (orders stay readable with the order
  tokens saved in the browser that bought them).
- Rotating `AUTH_SIGNING_KEY` signs everyone out and ends every guest identity.
- A guest who signs in to an account that already bought for the same event has the two
  totals added and capped at 8. The account can then buy nothing more for that event, but
  it may already hold more than 8 seats bought before the merge, two identities' worth.
  `verify:sales` reports such accounts rather than hiding them.
