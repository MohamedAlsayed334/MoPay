# PayLink (MoPay) — final report

Phase 2 / final deliverable. Date: 2026-12-18. Team: Mohamed Alsayed, Mohamed Tamer and Mohamed Ahmed.

## 1. Summary

PayLink is a bill-payment and wallet backend built for the course brief. Phase 1 delivered
the requirements pack, seven design diagrams, the DevOps foundation and the prompt log.
Phase 2 delivered the working system: a NestJS modular monolith on PostgreSQL 17 and Redis 7,
an asynchronous worker, three mock billers, eight hard-case tests, five design patterns,
TDD evidence, CI/CD with a local deploy and rollback, and the documentation in `docs/`.

Current verified baseline on `main` (commit `8016eca`, GitHub Actions run `50310835393`,
2026-12-18) plus subsequent merges through `origin/main` commit `a075248`:

| Check | Result |
| --- | --- |
| Jest suites | 36 passed / 36 total (at `8016eca`) |
| Jest tests | 186 passed / 186 total (at `8016eca`) |
| Domain line coverage | 87.19% (1212 / 1390), gate is 70% (at `8016eca`) |
| Statements / functions / branches | 86.57% / 93.44% / 67.11% (at `8016eca`) |
| Database tables / migrations | 21 tables across 18 versioned TypeORM migrations (`a075248`) |
| Public REST endpoints (OpenAPI 3.x) | 29 public endpoints (+1 `/internal/*` stripped), CI gate >= 20 (`a075248`) |
| Lint and build | pass |
| Stack smoke test and OpenAPI check | pass; `scripts/check-openapi.js` enforces OpenAPI 3.x, `/health`, no `/internal/*`, >= 20 endpoints (PR #80) |
| Performance CI job (`NFR-1`/`NFR-2`) | dedicated `performance` job added in `.github/workflows/ci.yml` (`npm run test:perf`, PR #71) |
| Deploy job on `main` | pass; deploy script self-test passes |

**Merged on `main` after `8016eca` (through `a075248`):**

- **PR #71** (`61412b0`): NFR-1 & NFR-2 performance/volume integration tests (`payment-processing.performance.integration.spec.ts`), isolated `performance` CI job, and fraud-check connection reuse fix.
- **PR #78** (`9525433`): FR-27 completed-payment refund request and support approve/reject endpoints, plus migration `1765901400000-Refunds.ts`.
- **PR #79** (`ee66c2a`): FR-17 agent payment commission credited on completion.
- **PR #80** (`5c95787`): CI OpenAPI 20+ endpoint gate (`scripts/check-openapi.js`).
- **PR #81** (`a075248`): 4-role operations console (`frontend/`) and demo seed script (`scripts/seed-demo.js`).

## 2. Architecture overview

**Style:** modular monolith with event-driven side workers, as decided in ADRs
[0001](adr/0001-modular-monolith-and-event-driven-evolution.md),
[0002](adr/0002-module-communication-and-async-boundaries.md) and
[0003](adr/0003-data-ownership-and-boundaries.md).

The system has one deployable codebase in two processes (the API from `dist/main.js` and the
worker from `dist/worker.js`, from the same image) and five compose services: `app`, `worker`,
`db`, `redis` and `mocks`.

| Module | Responsibility |
| --- | --- |
| Accounts & Wallet | users' wallets, ledger, double-entry holds/settlements/refunds, derived balances, idempotent top-up |
| Auth | login and JWT with role claim (`CUSTOMER`, `AGENT`, `SUPPORT`, `ADMIN`) |
| Biller Catalog | admin billers and services; active-only public catalog |
| Payment Processing | inquiries, idempotent payments, state machine, outbox events, re-query scheduling, callbacks |
| Biller Integration | `BillerGateway` port, adapters and factory for ElectroCo v1/v2, AquaCo and TopUpNet, settlement CSV |
| Fees & Commissions | fee rules by strategy (fixed, percent, tiered, promotion), agent commission, admin fee-rule edits |
| Fraud Checks | blocked accounts, amount range, daily limit, velocity, auto-block; chain of rules |
| Notifications | worker consumer for SMS/push delivery with retries and dedupe by `(event_id, channel)` |
| Reconciliation | worker consumer for settlement compare, `MATCHED` / `MISMATCH`, Unknown resolution |
| Admin / Support / Platform | admin config and verification, daily totals, support lookup and audit view, audit/config/money/validation ports |

**Money path.** A payment is created by an inquiry snapshot or by `POST /payments` with a
requester-scoped `Idempotency-Key`. The payment lifecycle has eight states and nine legal
transitions (`Initiated`, `FundsHeld`, `SentToBiller`, `Completed`, `Rejected`, `Failed`,
`Unknown`, `Refunded`). The wallet row is locked with `SELECT ... FOR UPDATE` and the hold,
payment transition, `PaymentEvent`, audit entry and outbox event commit in one transaction.
Wallet balances are derived from the ledger (no balance column) and every entry is
double-entry and zero-sum, so a crash cannot leave a half-charged payment.

**Reliability rules.**

- **Events:** outbox rows are written in the payment transaction; a publisher claims rows with
  `FOR UPDATE SKIP LOCKED` and publishes to Redis Streams (`paylink.events`). A Redis outage
  does not block a payment; rows stay `PENDING` until recovery. Each consumer group has an
  inbox keyed by `event_id`, so duplicate delivery is a no-op.
- **Re-queries:** timeouts move `SentToBiller -> Unknown`; the schedule (`next_requery_at`,
  `requery_count`) lives in PostgreSQL with configurable 1/5/15 minute delays and three
  attempts. A poller runs every 60 s by default.
- **Reconciliation:** the worker compares the event projection with settlement CSV records
  through a `fetchSettlement(date)` port. An `Unknown` payment found in settlement is
  resolved through an internal HTTP command protected by a shared secret, so resolution works
  even while Redis is down.
- **Boundaries:** each module owns its tables (ADR-0003); cross-module reads/writes go through
  ports. An ESLint import rule and an architecture test enforce the boundary. Only
  `biller-integration/electroco/**`, config and mocks changed for the ElectroCo v2 request
  (section 4).
- **Migrations & tables:** 18 versioned TypeORM migrations run automatically at app start,
  creating **21 tables** (brief minimum: 10): `audit_logs`, `config_settings`, `users`,
  `wallets`, `ledger_entries`, `payments`, `payment_events`, `fee_rules`, `billers`,
  `biller_services`, `inquiries`, `payment_attempts`, `account_blocks`, `outbox_events`,
  `notification_inbox`, `reconciliation_inbox`, `notifications`, `settlement_files`,
  `reconciliation_payment_view`, `reconciliation_items` and `refunds`. Indexes, triggers
  (including append-only audit protection) and default config are reproducible from a clean
  database.
- **API surface:** **29 public REST endpoints** documented in OpenAPI 3.x (brief minimum:
  20), plus 1 internal endpoint (`POST /internal/payments/:reference/biller-result`)
  stripped from the OpenAPI document and protected by a shared secret. CI enforces both
  rules via `scripts/check-openapi.js`.
- **Operations console:** a 4-role static demo console (`frontend/`, served at `/demo`) and
  `scripts/seed-demo.js` (PR #81) cover Customer, Agent, Support and Admin flows.

The one-page trade-off analysis (performance, availability, modifiability) is in
[architecture-quality-analysis.md](architecture-quality-analysis.md).

**Quality targets from the brief:**

| Target | Evidence | Status |
| --- | --- | --- |
| Correctness | Duplicate-request and concurrent-wallet tests (HC1, HC4) plus NFR-1 volume test (`payment-processing.performance.integration.spec.ts`, PR #71): one charge per key, zero negative balances | Met |
| Performance | Dedicated `performance (NFR-1/NFR-2)` CI job (`npm run test:perf`, PR #71) asserts 100 payments/s sustained for 60 s against mock billers with PayLink-side p95 < 300 ms and zero failures; raw p95/p99 printout is not yet copied into this repo | Test implemented in CI (log printout pending) |
| Resilience | Outbox keeps payments working if Redis is down; each biller has its own adapter and 10 s timeout | Designed and tested |
| Modifiability | ElectroCo v2 changed 9 files, all in integration, config, mocks and prompt log (section 4) | Met |
| Auditability | Audit entry written in the same transaction as each money movement; `audit_logs` table is append-only | Met |
| Testability | 87.19% domain line coverage (at `8016eca`), gated at 70% in CI | Met |

## 3. Design patterns

Five catalogue entries cover six patterns (Adapter plus its Factory companion). Each entry in
[pattern-catalogue.md](pattern-catalogue.md) has the problem, code before, AI refactoring
prompt and answer, critique, final code and folder mapping.

| Pattern | Problem before | Where it lives now | Main gain |
| --- | --- | --- | --- |
| Adapter + Factory | biller wire formats would sit in Payment Processing | `src/modules/biller-integration/` (`biller-gateway.ts`, `biller-gateway.factory.ts`, `electroco/`, `aquaco/`, `topupnet/`) | new billers and ElectroCo v2 stay inside Biller Integration |
| Strategy | one `switch` in `FeesService` mixed rule ordering and rule math | `src/modules/fees/strategies/` | each rule type is a small, unit-testable class |
| State | transition table and outcome `switch` in one service | `src/modules/payment-processing/payment-states.ts` | each state owns its legal targets; constants derive from handlers |
| Chain of Responsibility | one long if-chain in `FraudService` with database calls inside each check | `src/modules/fraud/rules/` | rules are pure and ordered; I/O stays in the caller's transaction |
| Observer | channel loop calling the sender directly inside retry code | `src/modules/notifications/notifications.service.ts` | channel fan-out is explicit and easy to extend |

Every refactor kept behavior: the full suite stayed green, and each critique records what was
fixed, rejected as unnecessary or rejected as risky.

## 4. ElectroCo v2 change request

The v2 contract changes field names, uses piaster amounts and signs the body with
HMAC-SHA256. It is selected by `ELECTROCO_API_VERSION=v2` and mocked by the same mock
service.

Proof from the merged pull request #66 (`git diff --stat 2e49270^1 2e49270`): **9 files
changed, 944 insertions, 4 deletions**.

| Changed file | What changed |
| --- | --- |
| `.env.example`, `docker-compose.yml` | `ELECTROCO_API_VERSION` and HMAC secret wiring |
| `mocks/electroco.js` | v2 mock routes, signed probes and settlement lines |
| `src/modules/biller-integration/biller-gateway.factory.ts` | choose v1 or v2 adapter by config |
| `src/modules/biller-integration/biller-integration.module.ts` | register the v2 adapter and settlement support |
| `src/modules/biller-integration/electroco/electroco-v2.adapter.ts` | v2 request/response mapping and signing |
| `src/modules/biller-integration/electroco/electroco-v2.adapter.spec.ts` | v2 adapter tests (HC8) |
| `src/modules/biller-integration/settlement-csv.ts` | parse v2 piaster amounts in settlement CSV |
| `docs/prompt-log.md` | prompt-log row for the change |

**Unchanged:** all other modules, including `accounts-wallet`, `payment-processing`,
`fees`, `fraud`, `notifications`, `reconciliation`, `biller-catalog`, `auth`, `admin`,
`support`, the domain entities and all migrations. No Payment Processing or Accounts &
Wallet file appears in the diff. The v2 adapter also supports the settlement route, so
hard case 7 (reconciliation mismatch) runs under v2 as well.

## 5. Tests, coverage and TDD evidence

**Test organisation.** Unit specs sit next to source files; DB-gated integration specs use
`describeIfInfra` and run in CI against the compose Postgres and Redis. The CI job runs
`npm run test:cov`, which enforces `coverageThreshold.global.lines = 70` over the listed
domain services, state handlers, fee strategies, money helpers and password helper.

**Coverage** from the green `main` run `50310835393`:

| Metric | Covered / total | Percent |
| --- | --- | --- |
| Lines | 1212 / 1390 | **87.19%** |
| Statements | 1270 / 1467 | 86.57% |
| Functions | 214 / 229 | 93.44% |
| Branches | 402 / 599 | 67.11% |

Strong files include `payment-processing.service.ts` (91.97%), `fraud.service.ts`
(93.93%), `accounts-wallet.service.ts` (89.32%), `notifications.service.ts` (98.07%),
`reconciliation.service.ts` (88.31%) and `support.service.ts` (100%). The lowest file is
`biller-catalog.service.ts` at 56.00% (84 / 150 lines); the global gate still passes, and
adding catalog tests is a sensible follow-up. Branch coverage is not gated.

**TDD evidence.** Five features show a failing-test commit, then the code, then a cleanup or
fix commit. The full commit sequences and example `git log` output are in
[testing-evidence.md](testing-evidence.md).

| Feature | Failing test commit | Code commit | Cleanup / fix commit |
| --- | --- | --- | --- |
| ElectroCo v1 inquiry + pay (#20) | `bffda09` | `1a1fd72` | `406a454` |
| Fraud checks and account blocks (#21) | `574936f` | `826b2db` | `8314f39`, `bdaba97` |
| AquaCo adapter and refund path (#24) | `3c42f9c` | `a8ed79f` | `c1cded9` |
| Reconciliation and settlement compare (#28) | `6bc2287` | `ffaf988` | `4f8bd29` |
| TopUpNet async callback (#25) | `d3288f3` | `63638ba` | `c6ead4d` |

**Eight hard cases** (all pass in the green `main` run):

| Hard case | What the test proves | Test file and line |
| --- | --- | --- |
| HC1 Duplicate request | same key and body returns the first result; one payment, one charge; concurrent race creates one payment | `idempotent-pay.integration.spec.ts:102` (race `:209`) |
| HC2 ElectroCo 12 s timeout | `Unknown`, money held, first re-query at +1 minute | `payment-requery.integration.spec.ts:146` |
| HC3 AquaCo refuses | refusal maps the reason, releases the hold and ends `Refunded`; above-bill maps `AMOUNT_ABOVE_BILL` and refunds | `inquiry-pay.integration.spec.ts:277`, `:346` |
| HC4 Concurrent wallet | 400.00 available, two 352.50 payments: one `FundsHeld`, one `Rejected INSUFFICIENT_FUNDS`, balance never negative | `concurrent-hold.integration.spec.ts:98` |
| HC5 SMS down on completion | retries 3 times, row `UNDELIVERED`, push still sent, payment stays `Completed` | `notifications.integration.spec.ts:123` |
| HC6 Duplicate callback | duplicate TopUpNet success callback changes nothing, records a duplicate attempt and logs | `topupnet-callback.integration.spec.ts:291` |
| HC7 Settlement mismatch | settlement line for a `Failed` payment is flagged `MISMATCH` | `reconciliation.integration.spec.ts:217` |
| HC8 New biller (ElectroCo v2) | inquiry and payment complete through v2 with the same gateway interface; v2 confined to integration, config and mocks | `electroco/electroco-v2.adapter.spec.ts:431` |

## 6. Pipeline and deployment

**CI workflow** (`.github/workflows/ci.yml`) runs on every push and on pull requests to
`main`:

1. `npm ci`, `npm run lint`, `npm run build`;
2. build the app image, pulling base images from ECR mirrors with retry
   (`docker-compose.ci.yml`; this avoids Docker Hub rate limits on shared runners);
3. `docker compose up -d --build --wait` for the full stack;
4. poll `/health` and run `curl -sf http://localhost:3000/api-json | node scripts/check-openapi.js`
   (checks OpenAPI 3.x, `/health`, zero `/internal/*` exposure and >= 20 operations; PR #80);
5. `docker compose config -q` and `npm run test:cov` (fails below 70% domain line
   coverage), then upload `coverage/` as `coverage-report`;
6. collect compose logs on failure and always tear the stack down.

A separate **`performance (NFR-1/NFR-2)` job** (PR #71) boots a fresh compose stack with
`RUN_PERF_TESTS=1` and runs `npm run test:perf` (`payment-processing.performance.integration.spec.ts`)
so the 60 s / 100 rps load run and 1,000-request concurrency run cannot interfere with the
shared coverage database.

**Deploy job** runs on pushes to `main` only, after `build` succeeds:

- `scripts/deploy-local.sh selftest` exercises deploy, failed-health and rollback with
  stubbed `docker`/`curl`/`git` (no daemon needed);
- `scripts/deploy-local.sh deploy` builds and starts all five services, checks `/health`
  within 60 s and records the deployed ref in `.deploy-ref`;
- if the deploy step fails, the job runs `scripts/deploy-local.sh rollback
  ${{ github.event.before }}` to rebuild and restore the previous commit, and still shows
  failure so the bad deploy is visible.

The same commands and verification steps are in [deploy-runbook.md](deploy-runbook.md).
Deployment options are compared in [deployment-comparison.md](deployment-comparison.md):

| Option | Monthly cost (course scale) | Scaling | Main risk |
| --- | --- | --- | --- |
| Local compose (current, also CI deploy target) | ~$0 | single machine, manual | no HA; laptop loss; state lost on hosted runners |
| Single VM + compose | ~$5–25 | vertical, later manual split | you own OS, TLS, backups and firewall |
| Managed containers + managed DB/Redis | ~$70–120+ | automatic per service, multi-zone | cloud wiring, cost spikes and lock-in |

**Recommendation:** keep local compose for grading and CI. If PayLink moves to a small
pilot, use one VM with off-box Postgres backups; move to managed containers only when
traffic and uptime need justify the cost.

**README runbook.** A stranger can start the system with two commands:

```bash
cp .env.example .env && docker compose up --build -d
curl http://localhost:3000/health
```

Migrations run automatically at app start. The README then points to the OpenAPI document,
the demo page, the CLI and the one-time catalog setup for the full payment demo.

## 7. AI lessons, with numbers from the prompt log

The full diary is in [prompt-log.md](prompt-log.md). One row is added for every interaction
that changed a deliverable.

**Numbers on `origin/main` (`a075248`, after removing the duplicate `T26` row).** **100
unique dated rows**: **17** from Phase 1 (November 2026) and **83** from Phase 2 (from
2026-12-16, when the team concentrated the Phase 2 implementation sprints ahead of the 18
December deadline). Five tool routes appear in the "tool and model" column: OpenCode (49
rows), Freebuff (46), 9router (4), Claude (3) and Antigravity (2); a few rows name two
tools. The verdict column has 19 rows starting with `Fixed` and 4 starting with `Accepted
with fix`. (This report-update interaction adds 1 more row at the bottom of
`docs/prompt-log.md`.)

**Where AI helped.**

- **Scaffolding and mapping:** writing the first tests, entities, migrations and adapters
  after the design was fixed was fast, especially with exact acceptance criteria. The five
  TDD sequences and 36 test suites exist because the prompt asked for a failing test first.
- **Review as a second pair of eyes:** reviews caught real defects before merge: the State
  refactor dropped the `BadRequestException` for an unknown outcome; the Strategy refactor
  used `-1` as a "no promotion" sentinel, which collides with a 0-cent fee; the refund path
  did not fail when a hold was missing; a missing `notification_target` was silently acked;
  the mock Dockerfile did not copy the new TopUpNet handler; and CI background pollers raced
  the outbox assertion. These are recorded as fixed rows in the log, not hidden.
- **Change confinement:** the ElectroCo v2 request touched only 9 files and left the money
  path untouched because the boundary was stated up front.
- **Repeatable evidence:** CI runs 186 tests and reports 87.19% domain line coverage against
  a 70% gate, so claims in this report are numbers from a real run, not estimates.

**Where AI failed, and what we changed in the prompts.**

- **First cuts were often plausible but incomplete.** Examples: the initial requirements
  check missed the stored-`Rejected` replay rule; the first use-case diagram missed the
  failed/Unknown/refund notification paths; the first fraud chain put database writes inside
  rules. The fix was to ask for a check against the brief and exact acceptance criteria
  before editing, and to run a review pass that lists findings with reasons.
- **AI over-designs.** Several suggestions were rejected as unnecessary or speculative:
  registering stateless fee strategies and fraud rules as Nest providers, adding a v2 adapter
  stub before the v2 ticket, and adding a new database enum value for duplicate callback
  attempts. The critique column in the pattern catalogue keeps those decisions.
- **AI can be confidently wrong about the codebase.** One review concluded that duplicate
  callback attempts needed a database migration; the column is a plain varchar, so the log
  was corrected instead of adding a migration. A compose callback URL was unreachable from
  the mocks container and was caught by review, not by the first test.
- **Tests need isolation from live pollers.** CI started the live app against the same
  database as Jest, and the outbox/requery pollers raced the assertions. We disabled both
  pollers in CI and made the timeout/re-query transition atomic.
- **Prompt lesson:** state the exact boundary, require a failing test before code, ask for
  review findings with file and reason, and keep rejected suggestions in the log. The log
  records at least six rows where an AI suggestion (or scope choice) was rejected with a
  reason, for example: no DB writes inside State classes (T06), no Nest-provider wiring for
  stateless Strategy rules (T08), no speculative ElectroCo v2 stub (T10), no I/O inside
  Chain rules (T11), no global settlement move in `applyBillerResult` (T15), and no commit on
  the prior TopUpNet branch for ElectroCo v2 (T19).

## 8. Limitations and follow-ups

- **Demo video (8 minutes):** not stored in this repository. Record a screen capture
  covering: (1) paying a bill through the ElectroCo mock via `/demo` or
  `scripts/paylink-cli.js`, (2) forcing a refusal through the AquaCo mock controls to watch
  `Failed -> Refunded`, and (3) showing the CI pipeline deploying on `main`.
- **Performance output printout:** the NFR-1/NFR-2 load test IS implemented and wired in CI
  (`npm run test:perf`, PR #71), asserting 100 payments/s for 60 s with PayLink-side
  p95 < 300 ms and zero failures; the raw printed p95/p99 lines from the latest CI job log
  should be attached or cited when submitting the PDF.
- **Coverage:** `biller-catalog.service.ts` line coverage is 56%; branch coverage is 67.11%
  overall. The 70% line gate passes.
- **Infrastructure:** one Postgres instance is a single point of failure; module table
  ownership is enforced by lint and tests, not separate database roles. Leader election for
  pollers is also a follow-up at larger scale.
- **Prompt log:** one row (`T02`) contains an unescaped pipe character; the verdict column
  contains free text, so counts in section 7 are based on row inspection rather than a
  strict schema.
