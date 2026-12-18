# TDD, coverage and hard-case evidence

Evidence from repository history and the GitHub Actions `CI / build` run. Last verified on `main` commit `c78609d` (CI run `50306329844`, 2026-12-18).

## 1. TDD evidence

Each feature below has a **test** commit that adds only failing tests, then a **feat** commit with the code, then a **cleanup / fix** commit. Branches merge with merge commits, not squash, so the sequence stays in `git log --first-parent` / branch history.

| # | Feature | Failing test commit | Code commit | Cleanup / fix commit |
| --- | --- | --- | --- | --- |
| 1 | ElectroCo v1 inquiry + pay (#20, T10) | `bffda09 test(biller): add failing tests for ElectroCo v1 inquiry and pay` | `1a1fd72 feat(biller): add mock platform with ElectroCo v1 inquiry and pay` | `406a454 fix(biller): harden inquiry pay flow after review` |
| 2 | Fraud limits, velocity, account blocks (#21, T11) | `574936f test(fraud): add failing tests for fraud checks and account blocks` | `826b2db feat(fraud): add fraud limits, velocity checks and account blocks` | `8314f39 refactor(fraud): model fraud rules as chain of responsibility`, then `bdaba97 fix(fraud): address fraud branch review findings` |
| 3 | AquaCo adapter + Failed-to-Refunded path (#24, T14) | `3c42f9c test(biller): add failing AquaCo adapter and refund-path tests` | `a8ed79f feat(biller): add AquaCo SOAP adapter and failed-payment refund path` | `c1cded9 refactor(biller): extract refused-payment refund step` |
| 4 | Reconciliation projection + settlement compare (#28, T18) | `6bc2287 test(reconciliation): add failing US-26 acceptance tests` | `ffaf988 feat(reconciliation): add projection, settlement compare, and internal resolution command` | `4f8bd29 fix(reconciliation): keep secret out of compose and preserve worker module boundary` |
| 5 | TopUpNet async accept + callback (#25, T15) | `d3288f3 test(biller): add failing TopUpNet async callback tests` | `63638ba feat(biller): add TopUpNet async adapter and callback endpoint` | `c6ead4d refactor(biller): simplify TopUpNet response parsing and callback delivery` |

Example (`git log` order for feature 2):

```text
574936f test(fraud): add failing tests for fraud checks and account blocks
826b2db feat(fraud): add fraud limits, velocity checks and account blocks
8314f39 refactor(fraud): model fraud rules as chain of responsibility
bdaba97 fix(fraud): address fraud branch review findings
```

## 2. Coverage results

CI runs `npm run test:cov` (Jest with `coverageThreshold.global.lines = 70`) and uploads `coverage/` as the `coverage-report` artifact. From the `main` CI run `50306329844`:

- **Test suites:** 33 passed, 33 total
- **Tests:** 179 passed, 179 total
- **Domain line coverage:** **87.19%** (1212 / 1390), above the 70% gate
- **Statements:** 86.57% · **Functions:** 93.44% · **Branches:** 67.11%

Domain files in `collectCoverageFrom` (`src/modules/**/*.service.ts`, `payment-states.ts`, fee strategies/registry, `money.ts`, `password.ts`):

| File | Line coverage |
| --- | --- |
| `modules/accounts-wallet/accounts-wallet.service.ts` | 89.32% (184/206) |
| `modules/admin/admin.service.ts` | 90.00% (36/40) |
| `modules/auth/auth.service.ts` | 90.62% (29/32) |
| `modules/auth/password.ts` | 100% (15/15) |
| `modules/biller-catalog/biller-catalog.service.ts` | 56.00% (84/150) |
| `modules/biller-integration/biller-integration.service.ts` | 92.30% (12/13) |
| `modules/biller-integration/payment-attempt.service.ts` | 100% (7/7) |
| `modules/fees/admin-fee-rules.service.ts` | 81.42% (57/70) |
| `modules/fees/fees.service.ts` | 93.75% (30/32) |
| `modules/fees/strategies/fee-strategy-registry.ts` | 93.33% (14/15) |
| `modules/fees/strategies/fixed-fee.strategy.ts` | 87.50% (7/8) |
| `modules/fees/strategies/percent-fee.strategy.ts` | 90.00% (9/10) |
| `modules/fees/strategies/promotion-fee.strategy.ts` | 91.66% (11/12) |
| `modules/fees/strategies/tiered-fee.strategy.ts` | 88.88% (8/9) |
| `modules/fraud/fraud.service.ts` | 93.93% (62/66) |
| `modules/notifications/notifications-consumer.service.ts` | 88.88% (16/18) |
| `modules/notifications/notifications.service.ts` | 98.07% (51/52) |
| `modules/payment-processing/inquiries.service.ts` | 100% (35/35) |
| `modules/payment-processing/outbox-publisher.service.ts` | 75.00% (36/48) |
| `modules/payment-processing/payment-processing.service.ts` | 91.97% (321/349) |
| `modules/payment-processing/payment-states.ts` | 93.75% (30/32) |
| `modules/platform/money/money.ts` | 95.91% (47/49) |
| `modules/reconciliation/reconciliation-consumer.service.ts` | 92.30% (24/26) |
| `modules/reconciliation/reconciliation.service.ts` | 88.31% (68/77) |
| `modules/support/support.service.ts` | 100% (19/19) |

The one low file is `biller-catalog.service.ts` (56%), which does not break the global 70% gate because other domain files are high. It is a candidate for more tests in a later ticket.

## 3. Eight hard-case test results

Hard cases follow `docs/phase2-spec.md` section 6. Every listed spec suite passed in the `main` CI run `50306329844` (33/33 suites, 179/179 tests).

| Hard case | What the test proves | Test file and line | Result |
| --- | --- | --- | --- |
| HC1 Duplicate request | Same `(requester, key, body)` returns the first result with one payment and no new ledger entry; concurrent same-key requests still create one payment | `src/modules/payment-processing/idempotent-pay.integration.spec.ts:102` (race case line 209) | PASS |
| HC2 ElectroCo 12s timeout | `TIMEOUT` moves `SentToBiller -> Unknown`, money stays held, status says being processed, and the first re-query is scheduled at +1 minute | `src/modules/payment-processing/payment-requery.integration.spec.ts:146` | PASS |
| HC3 AquaCo refuses | Refusal maps the reason, releases the hold and ends `Refunded`; above-bill refusal maps `AMOUNT_ABOVE_BILL` and ends `Refunded`; a refused re-query also auto-refunds | `src/modules/payment-processing/inquiry-pay.integration.spec.ts:277` and `:346`; also `aquaco.adapter.spec.ts:68`, `payment-processing.integration.spec.ts:167`, `payment-requery.integration.spec.ts:186` | PASS |
| HC4 Concurrent wallet | With 400.00 available, two concurrent 352.50 payments give one `FundsHeld` and one `Rejected INSUFFICIENT_FUNDS`; available never goes below 0 | `src/modules/payment-processing/concurrent-hold.integration.spec.ts:98` | PASS |
| HC5 SMS down on completion | SMS send fails, retried 3 times, row marked `UNDELIVERED`, push still sends and the payment stays `Completed` | `src/modules/notifications/notifications.integration.spec.ts:123` | PASS |
| HC6 TopUpNet duplicate callback | A duplicate success callback (`DUPCB`) changes nothing again, is recorded as a duplicate attempt and logged | `src/modules/payment-processing/topupnet-callback.integration.spec.ts:291` | PASS |
| HC7 Settlement mismatch | A settlement line for a payment PayLink has as `Failed` is flagged `MISMATCH` in the reconciliation report | `src/modules/reconciliation/reconciliation.integration.spec.ts:217` | PASS |
| HC8 New biller (ElectroCo v2) | Inquiry and payment complete through the v2 mock with the same `BillerGateway` interface; v2 stays inside the ElectroCo integration, config and mocks | `src/modules/biller-integration/electroco/electroco-v2.adapter.spec.ts:431` | PASS |

HC1-HC7 run against real Postgres and Redis in CI (DB-gated `describeIfInfra` specs run when `DATABASE_URL` is set). HC8 runs against the v2 mock and adapter.

## 4. How to repeat the checks

```bash
npm run lint
npm run build
npm run test:cov
RUN_PERF_TESTS=1 npm run test:perf
curl -sf http://localhost:3000/api-json | node scripts/check-openapi.js
```

`npm run test:cov` needs Postgres and Redis (CI starts them with `docker compose up -d --build --wait`). The coverage threshold in `package.json` fails the command if domain line coverage drops below 70%.

`npm run test:perf` (PR #71) runs the isolated NFR-1 (1,000 concurrent/duplicate requests across 50 wallets) and NFR-2 (100 payments/s for 60 s, PayLink-side p95 < 300 ms) volume suite in `src/modules/payment-processing/payment-processing.performance.integration.spec.ts`. CI runs it in its own `performance (NFR-1/NFR-2)` job with a fresh compose stack so it cannot interfere with the shared coverage database.

`scripts/check-openapi.js` (PR #80) validates that `/api-json` is OpenAPI 3.x, includes `/health`, exposes zero `/internal/*` paths, and documents at least 20 operations (29 public endpoints on `origin/main` commit `a075248`).
