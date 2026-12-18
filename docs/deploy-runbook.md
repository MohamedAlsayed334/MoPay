# Local deployment and rollback runbook

Covers NFR-7: `docker compose up` gives a healthy stack (`/health` returns 200)
within 60 s on a clean clone, and a bad deploy can be rolled back within
5 minutes. The same helper script is used locally and by the `deploy` job in
`.github/workflows/ci.yml`, so the runbook cannot drift from CI.

## Prerequisites

- Clean working tree (rollback checks this and refuses to run otherwise).
- Docker with the Compose plugin, `curl` and `git` on `PATH`.
- `cp .env.example .env` (secrets stay in the untracked `.env`).

## Deploy

```bash
./scripts/deploy-local.sh deploy
```

The script:

1. builds and starts all five services (`app`, `worker`, `db`, `redis`, `mocks`)
   with `docker compose build` and `docker compose up -d --wait`;
2. polls `http://localhost:3000/health` until it returns
   `{"status":"ok"}`, giving up after `HEALTH_TIMEOUT_S` seconds (default 60);
3. on success records the deployed git ref in the gitignored `.deploy-ref`
   file. A failed health check leaves the last good ref intact.

Verify manually if needed:

```bash
curl -fsS http://localhost:3000/health
curl -fsS http://localhost:3000/api-json | head -c 200
docker compose ps
```

## Rollback

If a deploy is unhealthy, restore the last good ref recorded in `.deploy-ref`:

```bash
./scripts/deploy-local.sh rollback
```

Or pass an explicit ref (needed on a fresh clone/CI runner where `.deploy-ref`
does not exist — use the commit before the bad push):

```bash
./scripts/deploy-local.sh rollback <previous-commit-sha>
```

Rollback checks out that ref, rebuilds the images, restarts the full stack and
waits for `/health` again. Rebuild plus the 60 s health budget stays well under
the 5 minute target on a normal machine; `time` the command when verifying.

## CI behaviour

On every push, `build` lints, builds, tests with coverage and smoke-tests the
stack. On a push to `main` only, `deploy` then runs after `build` succeeds:

- `selftest` exercises deploy, failed health and rollback with stubbed
  `docker`/`curl`/`git` (no daemon needed) — this is the automated verification
  of the rollback step;
- `deploy` stands up the full stack and checks `/health` within 60 s;
- if that step fails, the rollback step checks out `${{ github.event.before }}`
  and restores the previous stack with the same script. The job still reports
  failure so the bad deploy is visible; the running stack is the previous one.

On a self-hosted runner the stack and `.deploy-ref` persist between runs, so the
runbook commands above work directly on the runner. On hosted runners the
environment is discarded after the job, so the deploy job is a smoke deploy and
rollback is driven by `github.event.before` instead of `.deploy-ref`.
