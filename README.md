# MoPay — PayLink Phase 1

Backend for PayLink: customers pay electricity, water, mobile and internet bills from a wallet. The focus of Phase 1 is correctness under failure (timeouts, duplicates, concurrency) and the foundation that later phases build on.

## Phase 1 scope

This repository contains the DevOps foundation and the Phase 1 documentation:

- a minimal NestJS app exposing `GET /health`
- a PostgreSQL service via Docker Compose
- a CI workflow that installs, lints, builds and tests on every push
- the requirements pack in [docs/requirements.md](docs/requirements.md)
- seven design diagrams (six required plus the architecture view) in [docs/design/](docs/design/)
- the PDF and DOCX exports, `docs/paylink-phase1.pdf` and `docs/paylink-phase1.docx`

The `phase-1` tag is the final step: create it on `main` after CI is green.

See [docs/team-notes.md](docs/team-notes.md) for the decisions and handoff notes from the planning session.

## Local development

```bash
cp .env.example .env
docker compose up --build -d
curl http://localhost:3000/health
```

Expected response: `{ "status": "ok" }`.

Stop with `docker compose down`.

## Without Docker

```bash
npm ci
npm run lint
npm run build
npm test -- --watch=false --runInBand
npm run start:dev
```
