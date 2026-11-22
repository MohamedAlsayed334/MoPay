# PayLink — Phase 1 team notes

Source of truth for decisions made during the initial planning session (2026-11-21).
Read this before starting work. It is a notes file, not one of the five required diagrams.

## 1. Locked decisions — Person C (DevOps / quality)

| # | Decision |
|---|---|
| Q1 | Private repo `MohamedAlsayed334/MoPay` already created; branch protection on `main` already configured. |
| Q2 | Full protection gate: PR required, 1 non-author approval, CI status check `build` required, force-push/deletion blocked. |
| Q3 | Phase 1 app does **not** connect to Postgres. Compose starts the DB and passes `DATABASE_URL`; app only exposes `/health`. |
| Q4 | Credentials are placeholders in `.env.example`; real values only in untracked `.env`. Never paste real secrets into AI tools. |
| Q5 | `GET /health` returns `{ "status": "ok" }`. No DB ping, no global `/api` prefix in Phase 1. |
| Q6 | `docs/prompt-log.md` is opened with the required header and a row for the planning session itself. Every teammate appends their own rows. |
| Q7 | No Docker image for PDF rendering. Markdown is the source of truth; PDF is produced locally later with pandoc + TeX. `phase-1` tag is the final action after green CI and a prompt log with at least 5 rows, **including at least 5 rejected or fixed AI suggestions** (brief section 5, line "Prompt log: at least 5 new entries"). |
| Q8 | Bootstrap commit directly on `main` (README + docs skeleton), pushed to create the remote branch. All later work goes through PRs. App scaffold arrives in PR #1 from `devops/foundation`. |
| Q9 | Canonical names: `Customer`, `Agent`, `Wallet`, `LedgerEntry`, `Payment`, `PaymentAttempt`, `Biller`, `Refund`, `AuditLog`. `Payment.idempotencyKey` is unique per requester via `UNIQUE(initiated_by_user_id, idempotency_key)`, not an entity. `availableBalance`/`heldBalance` are derived from `LedgerEntry` rows. |
| Q10 | Ports-and-adapters inside a modular monolith: `Controller -> Use-case service -> Repository port -> Adapter`, plus a `BillerGateway` interface. |
| Q11 | TypeORM for Phase 2. Draw consistently now; do not install in Phase 1. |
| Q12 | Money is `NUMERIC(18,2)` in Postgres and a decimal library in code. Never JS `number`, `float`, or `double`. Percentage fees round half-up to 2 decimals; EGP only. (Team decision 2026-11-22, overriding the earlier 19,4 draft.) |
| Q13 | **Plan only:** 8 modules (6 core + Fraud Checks + Reconciliation) and 5 patterns (Adapter, Factory, Strategy, State, Chain of Responsibility). Not built or drawn in Phase 1. |
| Q14 | **Plan only:** `OutboxEvent` table and `EventPublisher` interface for the Phase 2 broker evolution. No broker in Phase 1 compose. |
| Q15 | Dockerfile: multi-stage `node:24-alpine`, non-root runtime, `npm ci` + `npm run build`, `CMD ["node","dist/main.js"]`. CI job named `build`, triggers push (all branches) + PR to `main`; steps `npm ci`, `npm run lint`, `npm run build`, `npm test -- --watch=false --runInBand`, `docker compose config -q`. No Docker build in CI. |
| Q16 | PDF later via locally installed pandoc + TeX: combine docs into `docs/report.md`, render `docs/paylink-phase1.pdf`, embed rendered PNGs of the 5 diagrams. |

## 2. Parked — Phase 2 architecture (not a Phase 1 decision)

- Keep `Accounts and Wallet`, `Payment Processing`, `Fees and Commissions`, `Biller Integration`, `Biller Catalog`, `Fraud Checks` inside one monolith/transaction boundary.
- Extract only `Notifications` and `Reconciliation` into event-driven/service-based components in Phase 2. This matches the brief wording ("evolve Notifications and Reconciliation to an event-driven/service-based style"), not a full microservice split.
- Record in `docs/design/evolution-notes.md` when Person B starts the design pack. No code or compose changes in Phase 1.

## 3. Brief facts kept for reference

- Section 2.6: commission is 40% of the **service fee**, credited on `Completed` only.
- Section 3.1 lists the 8 modules; section 3.3 is the NFR table; section 3.4 is Technical requirements.
- Detailed fee rules, examples and all resolved ambiguities now live in `docs/requirements.md`.
