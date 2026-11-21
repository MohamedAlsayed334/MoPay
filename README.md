# MoPay — PayLink Phase 1

Backend for PayLink: customers pay electricity, water, mobile and internet bills from a wallet. The focus of Phase 1 is correctness under failure (timeouts, duplicates, concurrency) and the foundation that later phases build on.

## Phase 1 scope

This repository currently contains the DevOps foundation only:

- a minimal NestJS app exposing `GET /health`
- a PostgreSQL service via Docker Compose
- a CI workflow that installs, lints, builds and tests on every push

The requirements pack, the five design diagrams, the final PDF and the `phase-1` tag are added later in the week.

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
