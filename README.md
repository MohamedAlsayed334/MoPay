# MoPay — PayLink Phase 1

Backend for PayLink: customers pay electricity, water, mobile and internet bills from a wallet. The focus of Phase 1 is correctness under failure (timeouts, duplicates, concurrency) and the foundation that later phases build on.

## Phase 1 scope

This repository contains the DevOps foundation and the Phase 1 documentation:

- a minimal NestJS app exposing `GET /health`
- a PostgreSQL service via Docker Compose
- a CI workflow that installs, lints, builds and tests on every push
- the requirements pack in [docs/requirements.md](docs/requirements.md)
- seven design diagrams (six required plus the architecture view) in [docs/design/](docs/design/)
- the full Phase 1 report in [docs/PayLink_Phase1_Report.pdf](docs/PayLink_Phase1_Report.pdf)
- the superseded requirements-only exports, `docs/paylink-phase1-old.pdf` and `docs/paylink-phase1-old.docx`

The `phase-1` tag is the final step: create it on `main` after CI is green.

See [docs/team-notes.md](docs/team-notes.md) for the decisions and handoff notes from the planning session.

## Local development

```bash
cp .env.example .env
docker compose up --build -d
curl http://localhost:3000/health
```

Expected response: `{ "status": "ok" }`.

Stop with `docker compose down`. For the main-branch deploy job, health check
and rollback steps, see [docs/deploy-runbook.md](docs/deploy-runbook.md).
For the architecture trade-offs and the deployment options, see
[docs/architecture-quality-analysis.md](docs/architecture-quality-analysis.md)
and [docs/deployment-comparison.md](docs/deployment-comparison.md).
For the design patterns and the test evidence, see
[docs/pattern-catalogue.md](docs/pattern-catalogue.md) and
[docs/testing-evidence.md](docs/testing-evidence.md).

## Without Docker

```bash
npm ci
npm run lint
npm run build
npm test -- --watch=false --runInBand
npm run start:dev
```
