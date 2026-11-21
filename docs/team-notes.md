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
| Q7 | No Docker image for PDF rendering. Markdown is the source of truth; PDF is produced locally later with pandoc + TeX. `phase-1` tag is the final action after green CI and >= 5 prompt-log rows. |
| Q8 | Bootstrap commit directly on `main` (README + docs skeleton), pushed to create the remote branch. All later work goes through PRs. App scaffold arrives in PR #1 from `devops/foundation`. |
| Q9 | Canonical names: `Customer`, `Agent`, `Wallet`, `LedgerEntry`, `Payment`, `PaymentAttempt`, `Biller`, `Refund`, `AuditLog`. `Payment.idempotencyKey` is a UNIQUE column, not an entity. `availableBalance`/`heldBalance` are derived from `LedgerEntry` rows. |
| Q10 | Ports-and-adapters inside a modular monolith: `Controller -> Use-case service -> Repository port -> Adapter`, plus a `BillerGateway` interface. |
| Q11 | TypeORM for Phase 2. Draw consistently now; do not install in Phase 1. |
| Q12 | Money is `NUMERIC(19,4)` in Postgres and a decimal library in code. Never JS `number`, `float`, or `double`. |
| Q13 | **Plan only:** 8 modules (6 core + Fraud Checks + Reconciliation) and 5 patterns (Adapter, Factory, Strategy, State, Chain of Responsibility). Not built or drawn in Phase 1. |
| Q14 | **Plan only:** `OutboxEvent` table and `EventPublisher` interface for the Phase 2 broker evolution. No broker in Phase 1 compose. |
| Q15 | Dockerfile: multi-stage `node:24-alpine`, non-root runtime, `npm ci` + `npm run build`, `CMD ["node","dist/main.js"]`. CI job named `build`, triggers push (all branches) + PR to `main`; steps `npm ci`, `npm run lint`, `npm run build`, `npm test -- --watch=false --runInBand`, `docker compose config -q`. No Docker build in CI. |
| Q16 | PDF later via locally installed pandoc + TeX: combine docs into `docs/report.md`, render `docs/paylink-phase1.pdf`, embed rendered PNGs of the 5 diagrams. |

## 2. Parked — Phase 2 architecture (not a Phase 1 decision)

- Keep `Accounts and Wallet`, `Payment Processing`, `Fees and Commissions`, `Biller Integration`, `Biller Catalog`, `Fraud Checks` inside one monolith/transaction boundary.
- Extract only `Notifications` and `Reconciliation` into event-driven/service-based components in Phase 2. This matches the brief wording ("evolve Notifications and Reconciliation to an event-driven/service-based style"), not a full microservice split.
- Record in `docs/design/evolution-notes.md` when Person B starts the design pack. No code or compose changes in Phase 1.

## 3. Handoff to Person A — requirements ambiguities and brief corrections

Facts quoted from `PayLink Year Work Project - Student Brief.pdf`:

- Section `2.6 Business rules`: "Agent commission — 40% of the service fee, credited to the agent's wallet when the payment completes." It is **40% of the fee, not of the bill amount and not a fixed amount**.
- Fee rules: electricity/water = 2.50 EGP fixed; mobile top-up = 1.5% of amount, min 1 EGP; internet = 2 EGP up to 200 EGP, 4 EGP above; promotion = fee 0 for one chosen biller with configurable dates.
- Commission examples: 350 EGP electricity -> fee 2.50 -> commission 1.00; 100 EGP mobile -> fee 1.50 -> commission 0.60; 50 EGP mobile -> fee 1.00 -> commission 0.40; 250 EGP internet -> fee 4.00 -> commission 1.60.
- Commission is credited only on `Completed`. Every credit creates a `LedgerEntry` (FR-5).
- **Brief correction:** the quality/NFR table is section **3.3**, not 3.4. Section 3.4 is Technical requirements. The module list is section **3.1**. The brief lists 8 modules (6 minimum + 2 extra).
- **Suggested decisions for A to accept or change:**
  - Promotion makes fee 0 -> commission = 40% x 0 = 0; agent earns nothing on that biller during the window.
  - Completed payment later refunded (FR-27) -> reverse commission with a `COMMISSION_REVERSAL` ledger entry; if the agent's available balance cannot cover it, block the refund and surface it to support (NFR: zero negative balances).
  - Other gaps A must decide: whether daily limit counts held funds or only completed payments; whether rejected attempts count toward the velocity rule; whether a customer can cancel a payment in `Unknown`; how NetCo batch is handled without live inquiry.

## 4. Status — Person C execution plan

1. Bootstrap commit on `main`: `README.md`, `docs/prompt-log.md`, `docs/team-notes.md`, `docs/design/.gitkeep`. Push to create remote `main`.
2. Branch `devops/foundation`: NestJS scaffold with `GET /health`, one passing Jest test, `Dockerfile`, `docker-compose.yml` (app + Postgres), `.env.example`, `.dockerignore`, `.github/workflows/ci.yml`.
3. PR #1 -> `main`; confirm the `build` check is green; merge.
4. Clean-clone check: `docker compose up --build -d`, `curl localhost:3000/health`, `docker compose down`.
5. Stop. No requirements text, no diagrams, no `phase-1` tag until A and B finish and the PDF is committed.
