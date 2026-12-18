# MoPay — PayLink

Backend for PayLink: customers pay electricity, water, mobile and internet bills from a
wallet. The repository contains the Phase 1 requirements, design and DevOps foundation,
and the Phase 2 working system: modular monolith, workers, mock billers, tests and CI/CD.

## Run in two commands

Requires Docker with the Compose plugin. Migrations run automatically when the app starts.

```bash
cp .env.example .env && docker compose up --build -d
curl http://localhost:3000/health
```

Expected response: `{ "status": "ok" }`.

The stack has five services: `app`, `worker`, `db`, `redis` and `mocks`. Stop with
`docker compose down`.

- API documentation (OpenAPI): <http://localhost:3000/api-json>
- Demo page: <http://localhost:3000/demo>
- Mock billers: <http://localhost:4000>

For the main-branch deploy job, health check and rollback steps, see
[docs/deploy-runbook.md](docs/deploy-runbook.md).

## What is in this repository

- [docs/final-report.md](docs/final-report.md) — final report: architecture, patterns,
  tests and coverage, pipeline, and AI lessons with prompt-log numbers
  ([PDF export](docs/PayLink_Final_Report.pdf), 6 pages)
- [docs/architecture-quality-analysis.md](docs/architecture-quality-analysis.md) and
  [docs/deployment-comparison.md](docs/deployment-comparison.md)
- [docs/pattern-catalogue.md](docs/pattern-catalogue.md) and
  [docs/testing-evidence.md](docs/testing-evidence.md)
- [docs/requirements.md](docs/requirements.md), [docs/design/](docs/design/) and
  [docs/PayLink_Phase1_Report.pdf](docs/PayLink_Phase1_Report.pdf)
- [docs/phase2-spec.md](docs/phase2-spec.md), [docs/adr/](docs/adr/) and
  [docs/prompt-log.md](docs/prompt-log.md)
- `scripts/paylink-cli.js` and the static demo page at `/demo`

## Demo client: CLI and web page

No Postman or browser devtools needed: `scripts/paylink-cli.js` (zero
dependencies, Node >= 18) and a single static page (served at `/demo`)
exercise the real API. `node scripts/paylink-cli.js --help` documents every
command.

One-time catalog setup: a clean database has no billers yet, while the
Electricity fee rule (2.50 EGP) is seeded by migration. Against the compose
`mocks` biller, any meter number returns a 350.00 EGP bill, so insert the
ElectroCo catalog rows once:

```bash
docker compose exec db psql -U mopay -d mopay \
  -c "INSERT INTO billers (name, code) VALUES ('ElectroCo','ELECTROCO');"
docker compose exec db psql -U mopay -d mopay \
  -c "INSERT INTO biller_services (biller_id, name, code, category, required_fields) SELECT id, 'Electricity bill', 'ELECTRICITY', 'ELECTRICITY', '[\"meterNumber\"]'::jsonb FROM billers WHERE code='ELECTROCO';"
```

Then demonstrate a full bill payment from the terminal (the API defaults to
`http://localhost:3000`; override with `API_BASE_URL` or `--base-url`):

```bash
node scripts/paylink-cli.js register +201012345678 correct-password
node scripts/paylink-cli.js topup 1000.00
node scripts/paylink-cli.js billers          # copy the service "id" printed here
node scripts/paylink-cli.js inquiry <SERVICE_ID> METER-001   # copy the inquiry "id"
node scripts/paylink-cli.js pay --inquiry <INQUIRY_ID> --idempotency-key demo-pay-0001
node scripts/paylink-cli.js status <REFERENCE_FROM_PAY>
node scripts/paylink-cli.js wallet
node scripts/paylink-cli.js logout
```

Expected: the inquiry shows amount `350.00`, fee `2.50`, total `352.50`; the
payment reaches `Completed`. Re-running the exact same `pay` command (same
`--idempotency-key`, same inquiry) returns the original payment reference
instead of charging again — try it before `status`. `register`/`login` save
the JWT to a gitignored, `0600` state file (`.paylink-cli-state.json`) so
later commands stay one-liners; the password is never stored.

The same flow is available in the browser at
<http://localhost:3000/demo> (or by opening `frontend/index.html` as a file —
CORS is enabled for local development): register/log in, top up, load
billers, inquire `METER-001`, pay, then check the payment status. Keeping
the same Idempotency-Key while clicking Pay again replays the payment.

## Without Docker

```bash
npm ci
npm run lint
npm run build
npm test -- --watch=false --runInBand
npm run start:dev
```
