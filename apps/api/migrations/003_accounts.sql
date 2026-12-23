-- Accounts: see docs/design/accounts.md.

-- Guests have no row until they buy or upgrade; then their uuid becomes this id.
CREATE TABLE users (
  id             uuid PRIMARY KEY,
  email          text,                          -- trimmed and lower-cased by the app; NULL for guests
  password_hash  text,                          -- NULL for guests
  role           text NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin')),
  token_version  int  NOT NULL DEFAULT 0,       -- bumped to sign out every device
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_guest_has_no_password CHECK ((email IS NULL) = (password_hash IS NULL))
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email)) WHERE email IS NOT NULL;

-- NULL for orders from before accounts and for the crowd simulator's bots.
ALTER TABLE orders ADD COLUMN user_id uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX orders_user_created_idx ON orders (user_id, created_at DESC) WHERE user_id IS NOT NULL;

-- Seats bought or being paid for, per account per event. The CHECK is the limit.
CREATE TABLE event_purchase_totals (
  event_id  uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  seats     int  NOT NULL,
  CONSTRAINT purchase_limit CHECK (seats BETWEEN 0 AND 8),
  PRIMARY KEY (event_id, user_id)
);
