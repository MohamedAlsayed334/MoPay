# Modular monolith with broker-backed workers for Notifications and Reconciliation

Phase 2 keeps PayLink as one NestJS deployable (the modular monolith) and evolves Notifications and Reconciliation to an event-driven style: Payment Processing commits domain events to an outbox in the same Postgres transaction as the payment state/ledger change, a publisher ships them to a Redis Streams broker, and separate worker containers (same image, worker mode) consume them. We chose this over splitting Notifications/Reconciliation into separate deployable services because the money path must keep a single DB transaction boundary (hard cases 1/4/5) and the brief only requires evolving “at least Notifications and Reconciliation to an event-driven or service-based style”.

## Status

Accepted (Phase 2 design, 2026-12-16).

## Considered options

- **A (chosen). One monolith deployable + Redis Streams + worker consumers.** Event-driven evolution is real (outbox, broker, async consumers, compose service), while hold/settle/release/state/audit remain one local transaction. Broker outage degrades notifications/reconciliation only; payments still commit because outbox rows accumulate.
- **B. Separate Notifications/Reconciliation deployables with their own processes.** Cleaner service boundary on paper, but forces cross-process DB ownership/idempotent consumers for money-adjacent flows now and makes “published event” vs “committed payment” a distributed failure mode.
- **C. Separate worker processes sharing the same DB.** Operational split without a real ownership boundary; weakest ADR story.

## Consequences

- Docker Compose runs: app (monolith), worker (same image, consumer mode), Postgres, Redis, mocks. The monolith remains the only writer of payment/ledger state.
- Re-queries stay inside Payment Processing, scheduled from the database (`next_requery_at`), not through the broker, so a broker outage never blocks payment resolution.
- Redis Streams was chosen over RabbitMQ (more routing surface than needed) and Kafka/Redpanda (heavier ops for course scale) because it gives lightweight consumer groups/ack/pending replay in compose.