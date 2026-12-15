# Module communication: sync ports in-process, outbox events out, internal commands back

Inside the monolith, modules communicate synchronously through public ports/use cases (no cross-module repository access). Payment Processing orchestrates payment flows by calling Biller Catalog, Fraud Checks, Fees & Commissions, Accounts & Wallet, and `BillerGateway` in-process; `ApplyBillerResult` is the single idempotent use case for biller responses, TopUpNet callbacks, DB-scheduled re-queries, and reconciliation outcomes. Asynchronous integration is only for Notifications and Reconciliation: the same DB transaction that commits a payment transition also commits `payment_events`, `audit_logs`, and an `outbox_events` row; a publisher polls outbox rows (`PENDING` → `PUBLISHED`, `FOR UPDATE SKIP LOCKED`) and `XADD`s to Redis Streams `paylink.events`.

## Status

Accepted (Phase 2 design, 2026-12-16).

## Communication rules

- **Sync/in-process (same request or scheduler run):** PP → BC/FR/FC/AW/BG ports. State change + ledger entries + `payment_events` + `audit_logs` + `outbox_events` commit in one DB transaction. Re-queries are scheduled by PP from DB (`payments.next_requery_at`, `payments.requery_count`) and executed by a PP poller; they never go through the broker.
- **Async/outbox → Redis Streams:** publisher ships committed outbox rows. Broker down => rows accumulate and payments still commit. Consumers run in worker mode, `XREADGROUP` from `paylink.events`, write to their own inbox table keyed by `event_id`, handle, then ack. Delivery is at-least-once; inbox makes handlers idempotent.
- **Commands back to the monolith:** TopUpNet callback hits a monolith HTTP endpoint and calls `ApplyBillerResult`. Reconciliation resolves Unknown by calling an internal monolith endpoint (`POST /internal/payments/{reference}/biller-result`) protected by a shared-secret header and not published in compose; the monolith executes `ApplyBillerResult` in its own transaction. Workers never write payment/ledger tables.
- **Event catalog (5):** `PaymentSentToBiller`, `PaymentCompleted`, `PaymentFailed`, `PaymentRefunded`, `PaymentBecameUnknown`. Each event is enriched with `event_id`, `occurred_at`, `payment_reference`, `requester_user_id`, `payer_wallet_id`, `biller_service_id`, `amount`, `fee`, `total`, `state`, `reason?`, and `notification_target` (contact/channel handle) so Notifications never reads users/wallets.
- **No `PaymentRejected` event:** rejection is decided and returned synchronously during the pay command (before/without a biller side effect that needs async fan-out). The caller receives the reason directly; Notifications/Reconciliation do not need an async rejected-payment workflow.

## Considered options

### Outbox delivery: polling vs publishing from a transaction hook

- **A (chosen). Poll `outbox_events` from DB (`SKIP LOCKED`).** Pros: publish is decoupled from commit, so a broker outage never rolls back or blocks the payment transaction; easy to retry, observe, and replay; works with any broker. Cons: small polling latency; needs publisher loop/backoff tuning.
- **B. Publish to Redis from an after-commit hook/callback.** Pros: lower latency, no poller. Cons: commit-then-publish is a crash window (committed row, no publish) unless you still persist an outbox; dual-write coordination adds failure modes; risks coupling payment commit path to broker availability if mis-implemented.

### Re-queries: DB-scheduled vs broker-carried

- **A (chosen). DB-scheduled (`next_requery_at`, `requery_count`) polled by PP.** Pros: broker outage never blocks payment resolution; schedule is durable/auditable in Postgres; easy to test with an injectable clock and configurable delays. Cons: requires a PP poller and row-claiming.
- **B. Broker-carried delayed jobs/messages.** Pros: broker handles delay/dispatch. Cons: broker outage blocks re-queries (violates the hard constraint), adds delayed-message semantics/visibility concerns, and splits payment-resolution control across systems.

### Reconciliation resolution command: internal HTTP vs direct import vs broker

- **A (chosen). Internal HTTP command to monolith (`/internal/...`, shared-secret, not published).** Pros: preserves “worker never writes payment/ledger tables” literally; runs `ApplyBillerResult` in PP’s transaction boundary; works even when broker is down. Cons: extra internal endpoint/auth to maintain; needs idempotent command handling.
- **B. Worker imports PP module and calls `ApplyBillerResult` directly.** Pros: no HTTP hop, simple in-process. Cons: worker process would execute payment/ledger writes, violating the stated boundary and blurring ownership.
- **C. Worker publishes a resolution command to Redis; monolith consumes it.** Pros: async boundary, no internal HTTP. Cons: makes reconciliation resolution depend on broker availability (conflicts with “broker outage never blocks payments”) and adds another command-consumer path.

## Consequences

- “In-process first” means the same use-case/port code runs before worker containers exist; worker mode is a deployment mode of the same image.
- Because notification targets are embedded at outbox-write time, PP reads contact via an Accounts port when emitting the event; this is the only cross-module read for notification delivery and it happens inside the monolith, not in the worker.
- Duplicate callbacks/retries/reconciliation outcomes converge because `ApplyBillerResult` is idempotent on terminal/duplicate states and consumers dedupe by `event_id`.
- Time-based re-query behavior uses configurable delays and an injectable clock so hard-case tests can advance time deterministically.