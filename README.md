# MoPay — PayLink

Backend and operations console for **PayLink**, an Egyptian bill-payment and wallet system (electricity, water, mobile, internet). Built with **NestJS** (TypeScript), **Node 24**, **PostgreSQL 17**, **Redis**, and **Docker Compose**.

---

## 1. Quick Start (Docker + Seeded Demo)

Requires Docker with the Compose plugin. Database migrations run automatically on startup.

```bash
cp .env.example .env && docker compose up --build -d
curl http://localhost:3000/health
```

Expected response: `{ "status": "ok" }`.

> **Docker `.env` note**: `.env.example` defaults mock biller URLs to `http://localhost:4000` for host development. When running `app` inside Docker Compose, point them at the Compose service names in `.env`:
> `ELECTROCO_BASE_URL=http://mocks:4000`, `AQUACO_BASE_URL=http://mocks:4000`, `TOPUPNET_BASE_URL=http://mocks:4000`, and `TOPUPNET_CALLBACK_URL=http://app:3000/callbacks/topupnet`.

Seed the 4 demo role accounts, starting wallet balances, and active biller catalog (`ElectroCo`, `AquaCo`, `TopUpNet`):

```bash
npm run seed:demo
```

### Running Services & URLs

| Service | URL / Port | Purpose |
| --- | --- | --- |
| `app` | <http://localhost:3000> | NestJS REST API (`GET /health`) |
| Demo Console | <http://localhost:3000/demo> | 4-role operations & customer UI |
| OpenAPI Spec | <http://localhost:3000/api-json> | OpenAPI 3.x JSON documentation |
| `mocks` | <http://localhost:4000> | Mock biller servers (ElectroCo, AquaCo, TopUpNet) |
| `worker` | — | Async Redis Streams consumer (Notifications & Reconciliation) |
| `db` / `redis` | `5432` / `6379` | PostgreSQL 17 and Redis 7 |

Stop the stack with `docker compose down`.

---

## 2. Seeded Demo Accounts & CLI

After `npm run seed:demo`, you can use **View As** -> **Demo Sign-In** at <http://localhost:3000/demo> (see [frontend/README.md](frontend/README.md)) or use `scripts/paylink-cli.js`:

| Role | Phone | Password | Starting Balance |
| --- | --- | --- | --- |
| `CUSTOMER` | `+201011111111` | `correct-password` | `2000.00 EGP` |
| `AGENT` | `+201022222222` | `correct-password` | `5000.00 EGP` |
| `SUPPORT` | `+201033333333` | `correct-password` | `0.00 EGP` |
| `ADMIN` | `+201044444444` | `correct-password` | `0.00 EGP` |

CLI quick flow (`node scripts/paylink-cli.js --help` for all commands):

```bash
node scripts/paylink-cli.js login +201011111111 correct-password
node scripts/paylink-cli.js billers
node scripts/paylink-cli.js inquiry <SERVICE_ID> METER-001
node scripts/paylink-cli.js pay --inquiry <INQUIRY_ID> --idempotency-key demo-pay-0001
node scripts/paylink-cli.js status <REFERENCE_FROM_PAY>
node scripts/paylink-cli.js wallet
```

---

## 3. Local Development & Testing

```bash
npm ci
npm run lint
npm run build
npm test -- --watch=false --runInBand   # Offline unit & smoke suites
npm run start:dev                        # Local NestJS dev server
```

- **Full Integration & Coverage** (requires PostgreSQL + Redis running, with `DATABASE_URL` and `REDIS_URL` set):
  ```bash
  npm run test:cov
  ```
- **NFR Performance Suite** (6,000 requests at 100 rps):
  ```bash
  RUN_PERF_TESTS=1 npm run test:perf
  ```
- **OpenAPI Readiness Check**: `node scripts/check-openapi.js`

---

## 4. Documentation Map

### Overview & Final Report
- [docs/final-report.md](docs/final-report.md) ([PDF export](docs/PayLink_Final_Report.pdf)) — End-to-end summary: architecture, patterns, ElectroCo v2 change, coverage, CI/CD, and AI lessons.
- [docs/brief.md](docs/brief.md) — Project brief, business rules, hard cases, and grading criteria.

### Phase 1 — Requirements & Design
- [docs/requirements.md](docs/requirements.md) — Functional requirements (user stories + acceptance criteria) and non-functional targets.
- [docs/design/README.md](docs/design/README.md) — Index of the 7 PlantUML diagrams (`01-use-case` through `07-architecture`) and PNG previews.
- [docs/team-notes.md](docs/team-notes.md) — Locked Phase 1 decisions, ledger journal model, and handoff notes.
- [docs/PayLink_Phase1_Report.pdf](docs/PayLink_Phase1_Report.pdf) — Combined Phase 1 submission PDF.

### Phase 2 — Architecture & Design Patterns
- [docs/phase2-spec.md](docs/phase2-spec.md) — Phase 2 module boundaries, tables, and API specifications.
- [docs/adr/](docs/adr/) — Architecture Decision Records:
  - [0001 — Modular Monolith and Event-Driven Evolution](docs/adr/0001-modular-monolith-and-event-driven-evolution.md)
  - [0002 — Module Communication and Async Boundaries](docs/adr/0002-module-communication-and-async-boundaries.md)
  - [0003 — Data Ownership and Boundaries](docs/adr/0003-data-ownership-and-boundaries.md)
- [docs/architecture-quality-analysis.md](docs/architecture-quality-analysis.md) — Performance, availability, and modifiability trade-offs.
- [docs/pattern-catalogue.md](docs/pattern-catalogue.md) — Five design patterns (Adapter/Factory, Strategy, State, Chain of Responsibility, Observer/Outbox) with AI refactoring critiques.

### Testing, CI/CD & Operations
- [docs/testing-evidence.md](docs/testing-evidence.md) — TDD commit sequences, CI coverage results, and the 8 hard-case automated tests.
- [docs/deploy-runbook.md](docs/deploy-runbook.md) — Main-branch local deploy job, `/health` verification, and rollback steps.
- [docs/deployment-comparison.md](docs/deployment-comparison.md) — Local Docker Compose vs VM vs managed containers.

### Frontend, Process & AI Log
- [frontend/README.md](frontend/README.md) — `/demo` console structure, role panels, and verification.
- [docs/prompt-log.md](docs/prompt-log.md) — Chronological AI interaction log and verdicts.
- [AGENTS.md](AGENTS.md) — Repository rules, Conventional Commits, and agent workflow conventions.
