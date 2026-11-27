# PayLink — Phase 1 team notes

Process and architecture decisions. Product decisions are in `docs/requirements.md`. Read this before starting work. It is a notes file, not one of the six required diagrams.

## 1. Locked decisions — Person C (DevOps / quality)

| # | Decision |
|---|---|
| Q1 | Private repo `MohamedAlsayed334/MoPay` already created; branch protection on `main` already configured. |
| Q2 | Full protection gate: PR required, 1 non-author approval, CI status check `build` required, force-push/deletion blocked. |
| Q3 | Phase 1 app does **not** connect to Postgres. Compose starts the DB and passes `DATABASE_URL`; app only exposes `/health`. |
| Q4 | Credentials are placeholders in `.env.example`; real values only in untracked `.env`. Never paste real secrets into AI tools. |
| Q5 | `GET /health` returns `{ "status": "ok" }`. No DB ping, no global `/api` prefix in Phase 1. |
| Q6 | `docs/prompt-log.md` is opened with the required header and a row for the planning session itself. Every teammate appends their own rows. |
| Q7 | No Docker image for PDF rendering. Markdown is the source of truth; the PDF and DOCX are exported locally and committed in `docs/`. `phase-1` tag is the final action after green CI and a prompt log with at least 5 entries, including 2 where the first AI answer was wrong and the prompt was improved (brief section 5, "Prompt log"). |
| Q8 | Bootstrap commit directly on `main` (README + docs skeleton), pushed to create the remote branch. All later work goes through PRs. App scaffold arrived in PR #1 from `devops/foundation`. |
| Q9 | See `docs/requirements.md` §3 for the canonical entity names, the requester-scoped idempotency key and the derived-balance rule. |
| Q10 | Ports-and-adapters inside a modular monolith: `Controller -> Use-case service -> Repository port -> Adapter`, plus a `BillerGateway` interface. |
| Q11 | TypeORM for Phase 2. Draw consistently now; do not install in Phase 1. |
| Q12 | See `docs/requirements.md` §6, D-15, for money precision, decimal types and rounding. |
| Q13 | **Design now, build in Phase 2:** 8 modules (the six kept in the monolith listed in §2, plus `Notifications` and `Reconciliation`) and 6 patterns (Adapter, Factory, Strategy, State, Chain of Responsibility, Observer). The architecture diagram is drawn in Phase 1; the code is not. |
| Q14 | **Plan only:** `OutboxEvent` table and `EventPublisher` interface for the Phase 2 broker evolution. No broker in Phase 1 compose. `OutboxEvent` is not one of the 17 tables in §4 and must not appear in the Phase 1 ER. |
| Q15 | Dockerfile: multi-stage `node:24-alpine`, non-root runtime, `npm ci` + `npm run build`, `CMD ["node","dist/main.js"]`. CI job named `build`, triggers push (all branches) + PR to `main`; steps `npm ci`, `npm run lint`, `npm run build`, `npm test -- --watch=false --runInBand`, `docker compose config -q`. No Docker build in CI. |
| Q16 | The full report export is `docs/PayLink_Phase1_Report.pdf` (requirements, diagrams, DevOps and prompt log). The earlier requirements-only exports are kept as `docs/paylink-phase1-old.pdf` and `docs/paylink-phase1-old.docx`. Markdown is the source of truth; re-export after any docs change. The PlantUML sources and PNG previews for diagrams 01–07 are in `docs/design/`. |

## 2. Parked — Phase 2 architecture (not a Phase 1 decision)

- Keep `Accounts and Wallet`, `Payment Processing`, `Fees and Commissions`, `Biller Integration`, `Biller Catalog`, `Fraud Checks` inside one monolith/transaction boundary.
- Evolve **at least** `Notifications` and `Reconciliation` into event-driven/service-based components in Phase 2. This matches the brief wording ("then evolve at least Notifications and Reconciliation to an event-driven or service-based style"), not a full microservice split.
- Record in `docs/design/evolution-notes.md` when Person B starts the design pack. No code or compose changes in Phase 1.

## 3. Brief facts kept for reference

- Section 2.6: commission is 40% of the **service fee**, credited on `Completed` only.
- Section 3.1 lists the 8 modules; section 3.3 is the NFR table; section 3.4 is Technical requirements.
- Detailed fee rules, examples and all resolved ambiguities now live in `docs/requirements.md`.

## 4. Shared model for the design pack

**Tables (17):** users, wallets, ledger_entries, payments, payment_attempts,
payment_events, billers, biller_services, fee_rules, config_settings, inquiries,
refunds, audit_logs, notifications, account_blocks, settlement_files,
reconciliation_items.

**Ledger:** `ledger_entries(id, transaction_id, wallet_id, bucket, amount, type,
payment_id, refund_id, created_at)`. `bucket` is AVAILABLE or HELD. `amount` is
signed NUMERIC(18,2). All entries with the same `transaction_id` sum to 0.
System accounts (FEE_INCOME, BILLER_CLEARING) are `wallets` rows with
`kind = SYSTEM`. `wallets` has no balance column; it is the row a payment locks
(`SELECT ... FOR UPDATE`) to stop concurrent overspending.

**Payment:** `reference, initiated_by_user_id, payer_wallet_id, biller_service_id,
account_ref, amount, fee, total, state, reason, idempotency_key, request_hash,
created_at`, with `UNIQUE(initiated_by_user_id, idempotency_key)`.

**Journal examples (352.50 payment, fee 2.50):**

| Step | Entries (wallet, bucket, amount) |
|---|---|
| Hold | Payer AVAILABLE -352.50, Payer HELD +352.50 |
| Complete | Payer HELD -352.50, BILLER_CLEARING +350.00, FEE_INCOME +2.50 |
| Commission | FEE_INCOME -1.00, Agent AVAILABLE +1.00 |
| Failed -> Refunded | Payer HELD -352.50, Payer AVAILABLE +352.50 |

`payment_events` and `config_settings` are real tables (US-11, US-20, US-24 and
NFR-8 need them) and are listed in `docs/requirements.md` §3 as `PaymentEvent`
and `ConfigSetting`. `OutboxEvent` stays a Phase 2 plan only (Q14).
