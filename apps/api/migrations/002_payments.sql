-- Payments done properly: see docs/design/payments.md.

-- One row per order's payment attempt, findable by id on any instance.
CREATE TABLE payments (
  order_id      uuid PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
  provider      text NOT NULL,
  -- Null only between the insert and the provider's create returning.
  provider_ref  text UNIQUE,
  method        text NOT NULL,
  status        text NOT NULL CHECK (status IN ('created', 'confirming', 'succeeded', 'failed', 'canceled')),
  amount_cents  int  NOT NULL CHECK (amount_cents >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Audit trail: one row per successful status change.
CREATE TABLE order_events (
  id           bigserial PRIMARY KEY,
  order_id     uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status  order_status NOT NULL,
  to_status    order_status NOT NULL,
  reason       text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events(order_id);

-- Webhook deliveries already handled. Kept across demo resets.
CREATE TABLE webhook_events (
  provider     text NOT NULL,
  event_id     text NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, event_id)
);

-- Side effects written in the same transaction as the status change. No FK to orders:
-- the worker treats a missing order as done.
CREATE TABLE outbox (
  id            bigserial PRIMARY KEY,
  topic         text NOT NULL,
  aggregate_id  uuid NOT NULL,
  payload       jsonb NOT NULL,
  available_at  timestamptz NOT NULL DEFAULT now(),
  attempts      int NOT NULL DEFAULT 0,
  last_error    text,
  processed_at  timestamptz
);
CREATE INDEX outbox_due_idx ON outbox(available_at) WHERE processed_at IS NULL;
CREATE INDEX outbox_aggregate_idx ON outbox(aggregate_id) WHERE processed_at IS NULL;

CREATE TABLE tickets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id    uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  seat_id     uuid NOT NULL UNIQUE REFERENCES seats(id),
  code        text NOT NULL UNIQUE,
  issued_at   timestamptz NOT NULL DEFAULT now(),
  scanned_at  timestamptz
);
CREATE INDEX tickets_order_idx ON tickets(order_id);

-- Seat ids are globally unique, so the double-sale guard no longer depends on the
-- caller passing the right event id.
ALTER TABLE order_seats DROP CONSTRAINT one_order_per_seat;
ALTER TABLE order_seats ADD CONSTRAINT one_order_per_seat UNIQUE (seat_id);

ALTER TABLE orders ADD CONSTRAINT orders_total_matches CHECK (total_cents = subtotal_cents + fees_cents);
