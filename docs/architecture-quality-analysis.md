# Architecture quality analysis

One-page analysis of the chosen Phase 2 architecture: a NestJS modular monolith with one Postgres 17 database, Redis Streams for async events, and a worker container that runs the Notifications and Reconciliation consumers. This follows ADR [0001](adr/0001-modular-monolith-and-event-driven-evolution.md), [0002](adr/0002-module-communication-and-async-boundaries.md) and [0003](adr/0003-data-ownership-and-boundaries.md).

## Chosen shape in one line

Payments, wallet and ledger run in-process in one database transaction. Notifications and Reconciliation consume enriched domain events through an outbox and Redis Streams. Re-queries are scheduled in the database, not through the broker.

## Performance

| Decision | Good | Cost |
| --- | --- | --- |
| One monolith, in-process ports (ADR 0002) | No network hop or serialisation between payment, wallet, fee and fraud modules. A payment flow is a few SQL statements, not several RPC calls. | All modules share one process and one connection pool, so a slow module or an exhausted pool slows the whole API. |
| Outbox + `FOR UPDATE SKIP LOCKED` publisher (ADR 0002) | Publishing never blocks a payment commit. Several publishers can run in parallel without double-sending rows. | Polling adds latency (up to one poll interval) to notifications. Each poll is a small query even when the outbox is empty. |
| DB-scheduled re-queries (`next_requery_at`, `requery_count`) | The schedule survives restarts and is queryable. No delayed-message support is needed from Redis. | The re-query poller is another periodic query, and a due payment waits for the next poll. |
| Derived wallet balances, no balance column (ADR 0003) | No balance column can drift from the ledger. Correctness is easy to test. | Balance reads sum ledger rows. This is fast at course scale but grows with history; a snapshot or index would be needed at high volume. |
| `SELECT ... FOR UPDATE` on wallet rows | Correct under concurrent payments (hard case 4); no negative balance. | Contention on the same wallet serialises payments. This is intended for one customer's wallet, but hot system wallets (fee income, clearing) could become a bottleneck. |

## Availability

- **Payment commit does not depend on Redis.** If Redis is down, outbox rows stay `PENDING` and `outbox_events` grows. Payments still work; notifications and reconciliation catch up when Redis returns. This was a hard constraint in ADR 0002.
- **At-least-once delivery with an inbox per consumer.** Redis Streams consumer groups plus a unique `event_id` inbox make duplicate deliveries a no-op. An ack lost after handling only causes a skipped duplicate, not a double notification.
- **One database is a single point of failure.** Postgres down means no payments, no login and no re-queries. Phase 2 uses one Postgres container; a production setup needs a managed HA database with backups (see [deployment-comparison.md](deployment-comparison.md)).
- **One monolith process and one worker process.** The compose stack uses `restart: unless-stopped`, and the CI deploy job checks `/health` and rolls back the previous stack if it fails. A crash in the monolith takes the API down until restart; the worker can restart independently without losing events (they stay in the stream and inbox tables).
- **Reconciliation resolution uses an internal HTTP command, not the broker** (ADR 0002), so an Unknown payment can still be resolved while Redis is down.
- **Re-query poller runs by default** every 60 s (`PAYMENT_REQUERY_POLL_MS`, set `0` to disable in tests). If the app restarts, due rows remain in Postgres with `next_requery_at`, so the schedule is not lost; the next poll picks them up.

## Modifiability

- **Clear module boundaries.** Each module owns its tables (ADR 0003); cross-module reads and writes go through ports. The boundary is checked by an ESLint import rule and an architecture test.
- **The ElectroCo v2 change is the proof.** It was absorbed by changing only `src/biller-integration/electroco/**`, config and `mocks/`; Payment Processing, Accounts & Wallet and the domain stayed unchanged.
- **Patterns have one home each.** Biller adapters and factory in Biller Integration, payment state handlers in Payment Processing, fee strategies in Fees & Commissions, fraud chain in Fraud Checks, Observer-style events in Notifications. A new biller, fee rule or fraud rule has one obvious place.
- **The cost of the event-driven split.** Two processes (app and worker) mean two deploy modes, inbox tables and a schema/event contract (`event_id`, payload fields, `notification_target`). Adding an event field requires updating the publisher payload and each consumer that uses it. This is the price of keeping workers out of payment tables.
- **The cost of code-enforced boundaries.** Separate Postgres roles per deployable are a stretch goal, so ownership is enforced by lint and tests, not by database privileges. A raw SQL query in the wrong module would not be blocked at runtime.
- **Schema changes are migrations.** All tables arrive by versioned TypeORM migrations, so a new environment or rollback path is reproducible with `npm run migrate` in the deploy script.

## Summary trade-off

The architecture spends some operational simplicity (a worker process, outbox polling, inbox tables) to keep the money path in one ACID transaction and to make Notifications and Reconciliation a real event-driven style. It spends some module boilerplate (ports, DTOs, projection) to make the biller change request and future billers cheap. For this system's priorities — correctness under failure, a small team, course scale — both trades are good. The weak points are a single Postgres instance, leader election for the pollers at larger scale, and balance reads that grow with ledger history.
