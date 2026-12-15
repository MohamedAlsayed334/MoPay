# Data ownership and storage boundaries

Each Phase 2 module owns its tables and exposes behavior through ports; no module reads or writes another module’s tables directly. The boundary is enforced in code (ESLint import rule + architecture test). Separate Postgres roles per deployable are a stretch goal; the runtime rule is still “worker reads/writes only its own tables”.

## Status

Accepted (Phase 2 design, 2026-12-16).

## Ownership map

| Owner | Tables / data | Notes |
|---|---|---|
| Accounts & Wallet | `users`, `wallets`, `ledger_entries`, `refunds` | Sole writer of wallet/ledger rows. Owns the full refund record and compensating money movement (D-9). Exposes hold/settle/release/credit, balance, contact for notification enrichment, and refund create/approve/execute commands. System wallets (`FEE_INCOME`, `BILLER_CLEARING`) are seeded wallet rows. No balance column; balances derived from `ledger_entries`. |
| Biller Catalog | `billers`, `biller_services` | Service/input/min-max/active lookup. |
| Payment Processing | `payments`, `payment_events`, `inquiries`, `outbox_events` | Owns payment lifecycle, idempotency, inquiry snapshot, and outbox row written in the same tx as the transition. `payments.next_requery_at` and `payments.requery_count` schedule/track DB-driven re-queries. For refunds, PP calls an AW port; it does not own the `refunds` table. |
| Biller Integration | `payment_attempts` | Owns every biller call/callback/re-query attempt record and the `BillerGateway` adapters (ElectroCo/AquaCo/TopUpNet/NetCo). |
| Fees & Commissions | `fee_rules` | Fee calculation/commission rules; reads config via port. No money rows. |
| Fraud Checks | `account_blocks` | Owns the block/velocity/limit rule chain and the block records (AUTO/MANUAL, expiry) — matching the domain/architecture design (02/07). Reads config and needed counts via ports. |
| Notifications | `notifications`, `notification_inbox` | Inbox keyed by `event_id` for idempotency. Handles enriched events only; never reads payments/wallets/users tables. |
| Reconciliation | `settlement_files`, `reconciliation_items`, `reconciliation_inbox`, `reconciliation_payment_view` | Projection fed by enriched events (reference/state/amount/biller/service/date/last_event_id). Compares normalised settlement records to projection; resolves Unknown via PP internal command. Never reads payments/ledger tables. |
| Shared/platform | `config_settings`, `audit_logs` | `audit_logs` is append-only, persisted through an Audit port; the Audit write runs inside the caller’s DB transaction. Config is read via port. |

## Considered options

### Table ownership: per-module ownership vs shared tables

- **A (chosen). Per-module table ownership with port-mediated access.** Pros: clear write authority, matches ports-and-adapters/modular-monolith boundaries, makes the ElectroCo change and worker isolation provable, reduces accidental coupling. Cons: requires explicit ports/DTOs for cross-module data (e.g. contact enrichment, refund command) and a small projection for reconciliation.
- **B. Shared tables / cross-module reads-writes.** Pros: fewer ports and less mapping up front. Cons: hidden coupling, unclear invariants (who may write ledger/refund/block rows?), makes worker “no payments tables” rule unenforceable, and weakens the architecture story.

### Boundary enforcement: code-level rules vs separate DB roles

- **A (chosen now). ESLint import rule + architecture test.** Pros: fast feedback in CI, easy to apply in a single NestJS repo, catches forbidden cross-module imports early. Cons: does not enforce DB privilege boundaries at runtime; discipline still required for raw SQL.
- **B. Separate Postgres roles/schemas per deployable.** Pros: strongest runtime isolation, makes worker read/write limits real. Cons: more migration/connection/credential complexity for course scale. Kept as a **stretch goal**; the runtime rule remains “worker reads/writes only its own tables”.

## Consequences

- `refunds` is owned entirely by Accounts & Wallet (record + compensating ledger entries). Payment Processing calls an AW refund port; it does not own refund state or money movement.
- `account_blocks` is owned by Fraud Checks (the rule/decision owner) to match the domain and architecture diagrams.
- The reconciliation projection is intentionally small and event-fed; it is the only payment data the reconciliation worker may store/read.
- ElectroCo v2 changes are confined to `src/biller-integration/electroco/**`, config, and `mocks/` (see Phase 2 spec), proving the adapter boundary.