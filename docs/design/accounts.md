# Accounts: identity, guests, one place in line, a per-person limit, roles

**Status:** accepted · **Session:** 4 · **Builds on:** [payments.md](payments.md), ADR 1–7

## 1. Why

Today a "buyer" is whoever holds a random session id. That has three consequences:

- One browser can open five tabs and stand in line five times.
- Nothing caps how many seats one buyer takes, eight at a time.
- Tickets live only in the browser that bought them: a cleared browser loses the order
  page, and there is no "My tickets".

This design gives every buyer a user id, keys the queue, the cart and orders to it, caps
seats per account per event, and adds an admin role for operations outside demo mode.

## 2. Goals and non-goals

**Goals**
- One place in line per account, across tabs and devices.
- At most 8 seats per account per event, enforced by Postgres.
- Joining stays one click: the web app makes a guest without asking.
- A guest can become a full account later and keep their orders.
- Orders can be found again from any device after signing in.
- An admin role that works outside demo mode.

**Non-goals, stated plainly**
- **Stopping one person with many identities.** Every limit here is per *account*, and a
  guest account costs nothing: a private window is a new guest. A real onsale would add a
  bot challenge, a verified phone or a card fingerprint. Guest creation is rate-limited
  per IP (section 3.6), which slows a script but does not stop a determined one.
- Email delivery: no verification or password-reset emails (no mail provider on the free
  plan). The UI says so.
- Social login, MFA, organizations.

## 3. Identity

### 3.1 Ruling: built into the API, not Supabase Auth

The plan named Supabase Auth. It isn't available: the Supabase organization is at its
two-free-project limit, and pausing other projects is not allowed.

| Option | Why not |
| --- | --- |
| Supabase Auth | No free project slot. |
| Neon Auth (managed Better Auth, free up to 60k MAU) | No anonymous sign-in, so guests would need the server to create users with an org-wide Neon API key, which can also delete the database. Its session is a cookie on Neon's domain, a cross-site cookie that Safari blocks. |
| **Built into the API** | Chosen. Users live in the same Postgres; guests need no database at all; tokens are verified with no network call. |

The cost is owning password storage, kept small and standard (section 3.4). The
provider sits behind an `AuthProvider` interface (section 9), so a managed one can
replace it later. No separate `local` provider is needed: this one makes no external
calls, so tests, the browser test and load runs use it unchanged.

### 3.2 Guests are stateless

The waiting room exists to keep the crowd away from Postgres (ADR 1, ADR 5). A guest is
therefore just two signed tokens around a random uuid; creating one touches nothing.

- `POST /auth/guest` picks a uuid and returns an access token and a refresh token for it
  (section 3.5), both with `guest: true`. No row is written.
- The guest's `users` row is written only when it is first needed: inside the order
  transaction (`INSERT INTO users (id) VALUES ($1) ON CONFLICT DO NOTHING`), or when the
  guest upgrades. Guests who never buy leave nothing behind.

### 3.3 Data

Migration `003_accounts.sql` (and `SCHEMA_VERSION = '003_accounts.sql'` in
`src/db/migrate.ts`):

```sql
CREATE TABLE users (
  id             uuid PRIMARY KEY,              -- the guest's uuid, kept on upgrade
  email          text,                          -- trimmed and lower-cased by the app; NULL for guests
  password_hash  text,                          -- NULL for guests
  role           text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  token_version  int  NOT NULL DEFAULT 0,       -- bump to sign out every device
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_guest_has_no_password CHECK ((email IS NULL) = (password_hash IS NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email)) WHERE email IS NOT NULL;

ALTER TABLE orders ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX orders_user_created_idx ON orders (user_id, created_at DESC) WHERE user_id IS NOT NULL;

CREATE TABLE event_purchase_totals (
  event_id  uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats     int  NOT NULL,
  CONSTRAINT purchase_limit CHECK (seats BETWEEN 0 AND 8),
  PRIMARY KEY (event_id, user_id)
);
```

- **Existing data needs no backfill.** Orders from before this have `user_id` NULL and no
  totals; they stay reachable through their order tokens.
- `idempotency_keys.session_id` now holds the user id. No schema change: the primary key
  `(session_id, key)` still works.
- The 8 is `MAX_SEATS_PER_PERSON` in code, equal to the CHECK.
  `MAX_SEATS_PER_SESSION` (one cart) stays configurable, capped at 8 by the config schema.

### 3.4 Passwords

- Async `scrypt` from `node:crypto`: N = 2^15, r = 8, p = 1, a 64-byte key, a 16-byte salt,
  `maxmem: 64 MiB` (Node's 32 MiB default is just too small for these parameters).
  Stored as `scrypt$15$8$1$<salt>$<hash>`, so the cost can be raised later; compared with
  `timingSafeEqual`. About 100 ms and 32 MiB per hash, which the rate limits keep rare.
- 8 to 128 characters, nothing else required (NIST 800-63B). Emails are validated with
  `z.email()`, trimmed and lower-cased.
- Sign-up answers 409 `email_taken`, which tells a caller that an email has an account.
  That is accepted for a ticket demo: it is far clearer for buyers. Sign-in therefore
  makes no constant-time claim.

### 3.5 Tokens

Every user token is a JWT signed with **`AUTH_SIGNING_KEY`** (Ed25519, PKCS#8 base64),
separate from `TICKET_SIGNING_KEY` and `ACCESS_TOKEN_SECRET`, and verified with jose
`jwtVerify` pinned to `algorithms: ['EdDSA']`, `issuer: 'onsale'` and the audience below.

| | User access token | Refresh token |
| --- | --- | --- |
| Audience | `onsale:user` | `onsale:refresh` |
| Lifetime | 15 minutes | 30 days, renewed on every refresh |
| Claims | `sub` (user id), `guest`, `role` (display only) | `sub`, `guest`, `ver` (the user's `token_version`; absent for guests) |
| Checked by | signature only | signature, plus one `SELECT token_version, role, email FROM users` for accounts |

- **Refresh is stateless on purpose.** Rotating, database-tracked refresh tokens with
  reuse detection sign people out whenever two tabs refresh at once or a response is lost.
  A signed refresh token can be used any number of times, so there is no race. The price:
  a stolen one works until it expires or the user signs out everywhere.
- **Signing out everywhere** (`POST /auth/signout-everywhere`, or a password change) bumps
  `token_version`, which kills every account refresh token at the next refresh and every
  access token within 15 minutes. Guests can't be revoked; they can do nothing but buy
  their own seats.
- **Storage in the browser.** The API and the web app are on different sites, so an
  httpOnly cookie from the API would be a third-party cookie. A same-origin proxy would
  fix that, but it would hide the client IP that rate limiting needs. Both tokens are
  kept in `localStorage` (`onsale.auth`). The strict Content-Security-Policy is the
  defense against script injection; that is weaker than an httpOnly cookie, and it is
  accepted for this demo.
- **Tokens from before this deploy** are rejected: the queue token and access pass move
  to new audiences (`onsale:queue:v2`, `onsale:shop:v2`) and require a uuid `sub`. Anyone
  mid-queue at deploy time joins again.

### 3.6 Endpoints

| Endpoint | Credential | Body | Success | Errors | Limit per IP |
| --- | --- | --- | --- | --- | --- |
| `POST /auth/guest` | none | — | 201 `Session` | — | 20/min (`AUTH_GUEST_RATE_PER_MIN`) |
| `POST /auth/signup` | optional guest refresh token in the body as `guestToken` | `email`, `password`, `guestToken?` | 201 `Session`; with `guestToken` the guest becomes this account | 400 `validation_error`; 409 `email_taken`; 401 `invalid_guest_token` | 5/min |
| `POST /auth/signin` | — | `email`, `password`, `guestToken?` | 200 `Session`; with `guestToken`, the guest's orders move to this account | 401 `invalid_credentials`; 429 `too_many_attempts` | 10/min, plus 5 failures per (email, IP) per 15 min |
| `POST /auth/refresh` | — | `refreshToken` | 200 `Session` | 401 `invalid_refresh_token` | 60/min |
| `POST /auth/signout-everywhere` | user access token | — | 204 | 401 `auth_required`; 403 for guests | 10/min |
| `GET /me` | user access token | — | 200 `User` | 401 `auth_required` | default |
| `GET /me/orders` | user access token | — | 200 `{ orders: OrderSummary[] }`, newest first, at most 50 | 401 `auth_required` | default |

```ts
type User = { id: string; email: string | null; guest: boolean; role: 'user' | 'admin' };
type Session = { user: User; userAccessToken: string; accessExpiresAt: number; refreshToken: string };
type OrderSummary = {
  orderId: string; eventId: string; status: 'pending' | 'paid' | 'failed'; createdAt: string;
  totalCents: number; seats: { id: string; section: string; row: string; number: number }[];
  ticketCount: number;
};
```

- The response field is `userAccessToken`, so it is never confused with the shop's
  access pass (`accessToken` in `/queue/status`).
- The sign-in failure counter lives in Redis, `authfail:{sha256(email)}:{ip}`, INCR with a
  15-minute expiry, cleared on success. Keying on the IP as well means nobody can lock a
  buyer out from elsewhere. It costs two Redis commands per failed sign-in.
- **Signup with `guestToken`** writes the user row with the guest's id:
  `INSERT … ON CONFLICT (id) DO UPDATE SET email = …, password_hash = … WHERE users.email IS NULL`.
  Zero rows means the guest was already upgraded: 409 `already_upgraded`.
- **Signin with `guestToken`** moves the guest's orders: in one transaction,
  `UPDATE orders SET user_id = $account WHERE user_id = $guest`, then adds the guest's
  totals to the account's with `LEAST(8, …)` (the limit holds; at worst the merged count
  is generous), then deletes the guest's totals and user row.

### 3.7 Which token each route takes

Every credential arrives as `Authorization: Bearer`, so each route checks a fixed list in
a fixed order:

| Route | Accepts, in order | Missing or invalid |
| --- | --- | --- |
| `POST /events/:id/queue` | user access token | 401 `auth_required` |
| `GET /events/:id/queue/status` | queue token (v2) | 401 `invalid_queue_token` (unchanged) |
| cart, checkout, leave | access pass (v2) | unchanged |
| `GET /orders/:id` | order token, then user access token (owner only) | 401 `auth_required`; 403 `forbidden` for another user's or a pre-accounts order |
| `/me`, `/me/orders`, `/auth/signout-everywhere` | user access token | 401 `auth_required` |
| `POST /events/:id/reset`, `POST /events/:id/simulate` | `ADMIN_TOKEN`, then user access token of an admin with `password` in the body | 401 `auth_required`; 403 `admin_required` |

The web client refreshes only on **401 `auth_required`**. Other 401s (an expired access
pass, an invalid queue or order token) are about the shop, not the user, and keep their
current handling.

## 4. Tying the onsale to the user

- **Joining needs a user.** `POST /events/:id/queue` takes the user access token, and the
  queue session id *is* the user id: a second tab's join finds the same entry and gets the
  same position. The "rejoin with an earlier queue token" branch is removed.
- **The cart and checkout are per user.** The access pass's `sub` is the user id, so all
  tabs share one cart. `PUT /cart` replaces the whole cart (ADR 2), so the last tab to
  change it wins, and "Leave" in one tab ends the shopping window for all of them. The
  seat page refetches the cart when its tab regains focus.
- **Checkout records the buyer** through a new `CheckoutInput.userId: string | null`. The
  routes set it from the access pass; the crowd simulator passes null. Only a non-null
  `userId` writes `orders.user_id`, creates the user row and counts against the limit.
- **Switching identity while shopping:** signing in or up while an access pass is live
  makes the web app leave the store and rejoin as the new identity, so no order is placed
  under the old one.

## 5. The per-person limit

**At checkout**, inside the order transaction and before the order row, so the totals row
is the first lock taken:

```sql
INSERT INTO users (id) VALUES ($2) ON CONFLICT DO NOTHING;
INSERT INTO event_purchase_totals (event_id, user_id, seats) VALUES ($1, $2, $3)
ON CONFLICT (event_id, user_id) DO UPDATE SET seats = event_purchase_totals.seats + EXCLUDED.seats;
```

- The upsert locks the user's row, so two orders for the same user run one after the
  other. The one that would pass 8 violates `purchase_limit` (SQLSTATE 23514, matched by
  constraint name with a new `isCheckViolation(err, 'purchase_limit')` in
  `lib/errors.ts`). After the rollback, checkout reads the user's current total and
  answers:

  ```json
  409 { "error": { "code": "limit_reached", "message": "You can buy at most 8 seats for this event; 2 left.", "remaining": 2 } }
  ```

  No payment is attempted, and no order exists, so the idempotency key is abandoned and
  the buyer may retry with fewer seats.
- **At the cart:** `PUT /cart` refuses more seats than the user's remaining allowance,
  with the same 409. That is one primary-key read on a route only admitted buyers reach,
  and it stops a buyer from holding seats they could never pay for. `GET /cart` returns
  `remaining`. Postgres at checkout stays the final word.
- **A failed order gives its seats back** inside `transition()`, which every failure path
  uses (checkout, reconciler, webhooks). For `pending → failed` with a non-null `user_id`,
  it runs `UPDATE event_purchase_totals SET seats = GREATEST(seats - $n, 0)` *before*
  deleting `order_seats`, so it takes the totals lock first, like checkout. The same lock
  order everywhere means no deadlock.
- A pending order counts against the limit until it settles (at most 15 minutes, the
  reconciler's give-up).
- **Reset** deletes the event's totals in the same transaction as its orders.

## 6. Roles

- **Who:** `users.role = 'admin'`, read from Postgres on every admin call (never trusted
  from the token), so removing the role takes effect at once. A guest can never be an
  admin.
- **What:** reset the onsale and start the crowd simulator outside demo mode. The
  simulator's caps still apply.
- **Destructive calls need the password again:** an admin sends `password` in the body
  of reset and simulate. A stolen access token alone can't wipe sales.
- **`ADMIN_TOKEN`** keeps working for scripts and CI, now also for `/simulate`.
- **Granting by user id, not email:** emails are never verified, so whoever registered an
  email first would otherwise be promoted. The operator signs in, copies their id from
  `GET /me` (the account menu shows it), and runs
  `npm run grant-admin -w apps/api -- <user-id>` against `DATABASE_URL_UNPOOLED`. It
  refuses guests.
- **Web:** outside demo mode the reset and simulate buttons appear only for admins and ask
  for the password. In demo mode they work for everyone, as today.

## 7. The web app

- **An auth store** (`src/lib/auth.ts`) keeps `Session` in `localStorage` under
  `onsale.auth`. The API client adds `userAccessToken` where needed. On a 401
  `auth_required` it refreshes once, using `navigator.locks.request('onsale.refresh')` so
  tabs take turns and re-read storage after waiting, then retries.
- **It never throws away credentials by accident.** It signs out only on a 401 from
  `/auth/refresh` itself, never on 429, 5xx or a network error. A guest whose refresh token
  is rejected starts a new guest and is told why.
- **Joining:** with no session, "Join the queue" first calls `POST /auth/guest`.
- **Pages:** `/signin` and `/signup` (each sends the current guest's `guestToken`, so
  nothing is lost), and `/me` "My tickets": orders newest first, linking to `/orders/:id`.
- **Header account menu:** a guest sees "Guest" and "Save your tickets: create an
  account"; an account sees its email. Both see My tickets and Sign out; an account also
  sees its user id and "Sign out everywhere".
- Order tokens saved before signing in keep working for those orders.
- The same styles and components as today; the redesign is session 5.

## 8. Rollout

1. The API deploy runs migration 003 in its build (additive only).
2. The API goes live. Web tabs still running the old bundle get 401 on join until they
   reload; queue tokens and passes issued before the deploy are rejected.
3. The web app deploys right after. The gap is about a minute, accepted for a demo.

## 9. Code layout

- `src/auth/provider.ts`: `interface AuthProvider { guest(); signup(email, password, guestToken?); signin(email, password, ip, guestToken?); refresh(token); signoutEverywhere(userId); verifyAccess(token): Promise<UserClaims>; user(claims); checkAdmin(userId, password?) }`.
- `src/auth/builtin.ts`: the provider above, with `src/auth/passwords.ts` (scrypt) and
  `src/auth/tokens.ts` (the jose sign and verify calls).
- `src/routes/auth.ts`: the `/auth/*` and `/me*` routes. A `requireUser` preHandler sits
  next to `requireAccess` in `buildApp.ts`; reset and simulate use an `isAdmin` check in
  `src/routes/index.ts` (`ADMIN_TOKEN`, or a signed-in admin plus `checkAdmin`).
- `src/auth/grantAdmin.ts`: the grant by user id, used by the script below.
- `Services.auth` wired in `createServices`.
- `scripts/grant-admin.ts` with an `npm run grant-admin` entry in `apps/api/package.json`.
- Config: `AUTH_SIGNING_KEY` (required outside dev and test; dev gets a throwaway key, so
  a restart signs dev users out), `AUTH_GUEST_RATE_PER_MIN`.
- Metrics: `onsale_auth_total{action="guest|signup|signin|refresh", result="ok|rejected|limited"}`
  in `lib/metrics.ts`.
- CORS: drop the leftover `x-session-id` allowed header.
- Load: `start-loadtest-api.sh` generates `AUTH_SIGNING_KEY`. Each k6 virtual buyer calls
  `POST /auth/guest` first (tagged `op:auth_guest`). That adds one cheap, database-free
  request per buyer, so 4.9's numbers are close to, but not identical with, 1.4's.
  `verify-sales.ts` also checks that no user has more than 8 paid seats for an event, and
  that each user's total equals the seats in their non-failed orders.
- DEPLOY.md: the `AUTH_SIGNING_KEY` row and command, `AUTH_GUEST_RATE_PER_MIN`, and
  granting the admin role. Rotating `AUTH_SIGNING_KEY` signs everyone out.

## 10. Testing

- **Tokens:** forged, expired and wrong-audience tokens get 401; a pre-deploy (v1) queue
  token or pass is rejected; a refresh after signing out everywhere gets 401; two
  concurrent refreshes both succeed.
- **Guests and accounts:** a guest is created without touching Postgres; signup with
  `guestToken` keeps the user id and the orders; signup with an invalid `guestToken` gets
  401 and creates nothing; signup on a taken email gets 409; signin with `guestToken` moves
  the guest's orders; 5 failed sign-ins from one IP get 429 while another IP still works.
- **One place in line:** a second tab (a second join by the same user) gets the same
  position.
- **The limit:** two concurrent orders that together pass 8 seats, exactly one succeeds
  and the other gets 409 `limit_reached` and can retry; `PUT /cart` beyond the allowance
  gets 409; an order failed by the reconciler or a webhook frees its seats; a simulator
  order has no user and skips the limit; reset clears the totals.
- **Orders:** `GET /orders/:id` gives the owner 200, another user 403, and a user token on
  a pre-accounts order 403; `/me/orders` lists only the caller's orders.
- **Roles:** a non-admin gets 403 on reset and simulate outside demo mode; an admin without
  the password gets 403; an admin with it gets 200; `ADMIN_TOKEN` still works.
- **Config and schema:** `AUTH_SIGNING_KEY` is required in production; migration 003
  applies to a database that already has orders.
- **Rejoin:** the existing rejoin tests in `http.test.ts`, `orders.test.ts` and
  `waitingRoom.test.ts` are rewritten for user-keyed sessions.
- The Playwright journey (4.8) runs as a guest.
