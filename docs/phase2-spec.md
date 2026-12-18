# PayLink Phase 2 spec (grilled 2026-12-16)

Authoritative Phase 2 implementation spec. It refines Phase 1 (`docs/requirements.md`, `docs/team-notes.md`, `docs/design/*`) and does not reopen locked product decisions (payment states, D-8/D-9/D-14/D-15, ledger rules, hard cases).

## Fixed constraints

- Stack: NestJS (TypeScript), Node 24, PostgreSQL 17, Docker Compose, GitHub Actions.
- Quality gates: ≥70% line coverage on domain logic (CI fails below); one automated test per hard case (§2.7); TDD evidence for ≥3 features (commit history: failing test → code → cleanup); no squash merges.
- Local deploy: `docker compose up` starts app + DB + Redis + mock billers; `GET /health` returns 200.
- ElectroCo v2 change is absorbed by changing only the ElectroCo integration (plus config and mocks) — no other module changes.

## 1. Runtime shape (ADR 0001)

- **Monolith** (NestJS, one deployable, one DB): owns HTTP API, payment orchestration, DB-scheduled re-queries, outbox publisher, and the internal reconciliation command endpoint.
- **Worker** (same image, different command/mode): runs Notifications and Reconciliation consumers (`XREADGROUP` on Redis Streams). No payment/ledger table access; owns only its inbox/projection/report tables.
- **Postgres 17**: system of record + outbox + inboxes/projection.
- **Redis (Streams)**: broker for domain events (`paylink.events`). Broker outage must not block payments.
- **Mocks**: separate `mocks/` service/container, independent of `src/`.

Built in-process first (same code, no worker container), then run consumers as the worker container.

## 2. Module communication (ADR 0002)

### Synchronous (in-process, ports/use cases)

- `Payment Processing` orchestrates: Biller Catalog (service lookup), Fraud Checks (rule chain), Fees & Commissions (fee/commission), Accounts & Wallet (hold/settle/release/credit/refund command, contact), Biller Integration (`BillerGateway`).
- `ApplyBillerResult` (PP use case, idempotent) is the only entry point for: live biller response, TopUpNet callback, DB-scheduled re-query result, reconciliation resolution. It locks the payment row, ignores terminal/duplicate outcomes, and performs allowed transitions.
- Re-queries are scheduled by PP via `payments.next_requery_at` and `payments.requery_count` (1, 5, 15 min; D-11/US-13). A PP poller claims due rows and calls the gateway then `ApplyBillerResult`. Never via broker. Delays are configurable and time is read through an injectable clock so time-based tests can advance deterministically. A re-query that the biller refuses becomes `Failed` and then auto-refunds to `Refunded` (US-32/HC3), the same as a live refusal.

### Asynchronous (outbox → Redis Streams)

- In the same DB transaction as a payment transition: write `payment_events` + `audit_logs` (Audit port, same tx) + `outbox_events` (status `PENDING`).
- Publisher polls `outbox_events` with `FOR UPDATE SKIP LOCKED`, `XADD`s to `paylink.events`, marks `PUBLISHED`. Commit/payment is never blocked by Redis.
- Consumers: `XREADGROUP` → insert inbox row (unique `event_id`) → handle → ack. At-least-once; duplicate `event_id` is a no-op.

### Commands / callbacks back to monolith

- TopUpNet callback: public mock->monolith HTTP endpoint → `ApplyBillerResult`.
- Reconciliation resolve: `POST /internal/payments/{reference}/biller-result` on monolith, shared-secret header, **not published in compose** → `ApplyBillerResult`. Used only when reconciliation must move an Unknown to Failed/Refunded per US-26/D-12.

### Event catalog (5, enriched)

`PaymentSentToBiller`, `PaymentCompleted`, `PaymentFailed`, `PaymentRefunded`, `PaymentBecameUnknown`.

Payload (all events): `event_id`, `occurred_at`, `payment_reference`, `requester_user_id`, `payer_wallet_id`, `biller_service_id`, `amount`, `fee`, `total`, `state`, `reason` (nullable), `notification_target` (contact/channel handle). Emitted by PP; PP reads contact via AW port at outbox-write time so workers never read users/wallets.

No `PaymentRejected` event is emitted: rejection is decided and returned synchronously during the pay command (before any async fan-out is needed), so the caller gets the reason directly.

## 3. Data ownership (ADR 0003)

| Owner | Tables | Notes |
|---|---|---|
| Accounts & Wallet | `users`, `wallets`, `ledger_entries`, `refunds` | Sole ledger/wallet writer. Owns refund records and compensating money movement end-to-end (D-9). Holds/settle/release/credit, balances (derived), contacts. System wallets seeded. |
| Biller Catalog | `billers`, `biller_services` | Active service lookup/validation. |
| Payment Processing | `payments`, `payment_events`, `inquiries`, `outbox_events` | Lifecycle/idempotency (`UNIQUE(initiated_by_user_id,idempotency_key)`), inquiry snapshot, outbox, `next_requery_at`, `requery_count`. For refunds PP calls an AW port; it does not own `refunds`. |
| Biller Integration | `payment_attempts` | Every gateway call/callback/re-query attempt; adapters implement `BillerGateway`. |
| Fees & Commissions | `fee_rules` | Fee/commission calc; no money rows. |
| Fraud Checks | `account_blocks` | Block/velocity/limit rule chain and block records (AUTO/MANUAL, expiry), matching design 02/07. |
| Notifications | `notifications`, `notification_inbox` | Idempotent by `event_id`; enriched events only. |
| Reconciliation | `settlement_files`, `reconciliation_items`, `reconciliation_inbox`, `reconciliation_payment_view` | Projection fed by events; compares normalised settlement records; resolves via internal command. |
| Shared/platform | `config_settings`, `audit_logs` | Append-only audit via port, written inside caller tx. |

Enforcement: ESLint module-import boundary rule + an architecture test. Separate DB roles per deployable = stretch goal.

## 4. Mock billers (`mocks/`, independent of `src/`)

One Node/TS compose service, one module/namespace per biller. Deterministic failure control by **account ref** (and test-only control endpoint):

- `TIMEOUT12` → delay 12 s (triggers PP 10 s timeout → Unknown).
- `DOWN` → 500 / unavailable.
- `REFUSE` → AquaCo refuses with error code (mapped by adapter → Failed/Refunded).
- TopUpNet phone ending `0000` → callback `failed`.
- `DUPCB` → TopUpNet sends the success/failed callback twice.
- Normal refs succeed per biller contract.

Surfaces:
- **ElectroCo v1**: REST/JSON, fast, inquiry by meter, immediate confirm. Settlement endpoint returns **CSV** for `GET /electroco/v1/settlement?date=YYYY-MM-DD`.
- **ElectroCo v2**: REST/JSON, changed field names, amounts in **piasters** (adapter converts to/from EGP), every request signed with **HMAC-SHA256** over the body (shared secret from config). Selected by `ELECTROCO_API_VERSION=v1|v2`.
- **AquaCo**: SOAP-style XML over HTTP, 2–4 s latency, rejects over-bill amount.
- **TopUpNet**: REST/JSON async. Accepts payment, returns `accepted`, then POSTs callback to the `callbackUrl` supplied by PayLink after a configurable delay; supports `DUPCB` and `0000`-failed.
- **NetCo (optional)**: CSV batch via shared volume.
- **Test-only control endpoint**: inject settlement lines / control behavior for deterministic reconciliation tests (not used by production code).

PayLink sends the TopUpNet callback URL in the payment request. Biller Integration parses settlement CSV into normalised records through a `fetchSettlement(date)` port; Reconciliation compares only normalised records.

## 5. ElectroCo v2 change boundary

Allowed to change: `src/biller-integration/electroco/**`, ElectroCo config entries, `mocks/` ElectroCo handlers, and ElectroCo-specific tests/fixtures. No changes to Payment Processing, Accounts & Wallet, Notifications, Reconciliation, other adapters, or domain models. Prove with `git diff --stat` (NFR-4 / change request).

## 6. Hard-case test wiring (compose + mocks + Postgres + Redis)

1. **Duplicate request**: same `(requester, idempotency key, body)` twice → one payment/one charge, second returns first result (DB unique + PP replay).
2. **ElectroCo 12s**: `TIMEOUT12` → 10s timeout, state `Unknown`, “being processed”, money held.
3. **AquaCo refuses**: `REFUSE` → `Failed` → `Refunded`, hold released, clear reason SMS.
4. **Concurrent wallet**: two payments same wallet, balance covers one → one `FundsHeld`, other `Rejected INSUFFICIENT_FUNDS`, balance never negative (`SELECT ... FOR UPDATE` + ledger).
5. **SMS down on completion**: complete payment; notification send fails → payment stays `Completed`, retries 3 then `UNDELIVERED`.
6. **TopUpNet duplicate callback**: `DUPCB` → completes once, second ignored/logged (idempotent `ApplyBillerResult` + attempt recorded).
7. **Settlement mismatch**: inject settlement line for a payment PayLink has `Failed` → reconciliation flags `MISMATCH`.
8. **New biller**: only new integration + config (demonstrated by ElectroCo v2 being confined; same rule applies).

## 7. ADRs / docs produced

- `docs/adr/0001-modular-monolith-and-event-driven-evolution.md` (style + A/B/C).
- `docs/adr/0002-module-communication-and-async-boundaries.md` (ports, outbox, streams, re-query/command rules, considered options).
- `docs/adr/0003-data-ownership-and-boundaries.md` (table owners, enforcement, considered options).
- This spec: `docs/phase2-spec.md`.

## 8. Remaining deliverables (Phase 2 / final)

- **Working system:** Accounts & Wallet, Biller Catalog, Payment Processing, Biller Integration, Fees & Commissions, and Notifications running with Postgres against ≥3 mock billers (ElectroCo, AquaCo, TopUpNet); API documented in OpenAPI.
- **TDD evidence:** for ≥3 features the commit history shows failing test → code → cleanup (no squash merges). ≥70% line coverage on domain logic reported by CI. One automated test per hard case (§2.7).
- **Five design patterns:** for each, problem + code before + AI refactoring prompt/answer + critique (wrong/unnecessary/risky) + final code, plus a pattern→repo-folders table.
- **Architecture:** ≥3 ADRs in `docs/adr/` (style, module communication, data ownership) each comparing ≥2 options with trade-offs; one-page quality analysis (performance, availability, modifiability); Notifications and Reconciliation evolved through a broker/event bus (or equivalent service split) running in docker compose.
- **ElectroCo v2 change request:** apply the v2 change (§4/§5); report lists exact changed files and shows other modules unchanged (`git diff --stat`).
- **Pipeline & local deployment:** on every push CI builds, lints, runs all tests, reports coverage, builds images; on `main` deploys full stack locally (self-hosted runner or compose on a team laptop), runs health check, documents rollback.
- **Deployment comparison (1 page):** local deployment vs two cloud options (e.g. VM and managed container service) on cost, scaling, risk.
- **Final report (≤15 pages):** architecture overview, pattern catalogue, test/coverage results, pipeline description, AI lessons (where it helped/failed, with numbers from prompt log).
- **Demo video (8 min):** pay a bill through a mock biller, show a failed payment being refunded, then show the pipeline deploying.
- **Prompt log:** ≥5 new entries including ≥5 AI suggestions rejected/fixed with reasons. README lets a stranger run the system with two commands.

## 9. Open implementation notes (not blocking)

- `notification_target` schema (phone/push handle fields) — define in AW/PP contract when implementing.
- Internal command auth secret name/rotation — config value, not hard-coded.
- NetCo volume/filename convention — fix when NetCo is implemented (optional).
- Separate DB roles per container — stretch goal; enforce by code rules now.
- Re-query delays configurable (`1/5/15 min` defaults, D-11/US-13) and time access via an injectable clock for deterministic time-based tests; `requery_count` persisted on `payments`.