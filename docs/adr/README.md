# Architecture decision records

1. [Redis for live state, Postgres for the truth](0001-redis-for-live-state-postgres-for-truth.md)
2. [Holds replace the whole cart, all or nothing](0002-all-or-nothing-cart-replacement.md)
3. [Idempotency keys plus a reconciler for checkout](0003-idempotent-checkout-and-reconciliation.md)
4. [Heartbeats and claim windows in the waiting room](0004-heartbeats-and-claim-windows.md)
5. [Request-driven admission instead of a leader-elected loop](0005-request-driven-admission.md)
6. [Maintenance and the crowd simulator on serverless](0006-serverless-maintenance.md)
7. [A Postgres outbox turns paid orders into tickets](0007-postgres-outbox-for-tickets.md)
8. [Built-in accounts with stateless guests, and a purchase limit Postgres enforces](0008-built-in-accounts-and-a-postgres-purchase-limit.md)
