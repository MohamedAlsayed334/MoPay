# Deployment comparison

One-page comparison of the current deployment with two cloud options: a single virtual machine (VM) and a managed container service. Costs are indicative monthly USD for a course-scale PayLink stack (app + worker, Postgres, Redis; mocks are used only in local/test), checked December 2026. Actual prices depend on region, usage and provider discounts.

## What is being deployed

The same two images in every option: the NestJS app (`node dist/main.js`) and the worker (`node dist/worker.js`, same image), plus Postgres 17 and Redis 7. The local stack runs all five services with `docker compose` (including the mocks service) and is driven by `scripts/deploy-local.sh`: build, `up -d --wait`, check `/health` within 60 s, record `.deploy-ref`, and roll back to the previous ref if the health check fails. On every push CI builds, lints, tests with coverage and smoke-tests the stack; on `main` the `deploy` job deploys and rolls back on failure (see [deploy-runbook.md](deploy-runbook.md)).

## Option A — local deployment (current)

Run on a team laptop or a self-hosted GitHub Actions runner with Docker Compose.

- **Cost:** ~$0 extra (uses existing hardware and free GitHub Actions minutes for public repos / included private-repo minutes). Electricity and laptop wear are the real cost.
- **Scaling:** vertical only. One machine runs app, worker, Postgres and Redis; adding load means a faster laptop. No HA, no multi-node failover.
- **Risk:** the stack is only reachable on the local network or via a tunnel; laptop sleep, disk loss or a clean runner (hosted runners discard state) loses `.deploy-ref` and data unless the Postgres volume is backed up. The rollback script is tested in CI with stubs and on a persistent self-hosted runner. This is the right choice for grading and demos, not for real customers.

## Option B — single VM with Docker Compose

A small Linux VM (for example Hetzner CX22: 2 vCPU, 4 GB RAM, ~€4–6/month; DigitalOcean or AWS Lightsail equivalents ~$6–24/month depending on size). The same compose file, images and deploy script run on the VM; CI can deploy over SSH.

- **Cost:** ~$5–25/month for the VM plus backups and a domain/TLS certificate. A managed Postgres backup or snapshot adds a few dollars. Much cheaper than a managed container platform at this scale.
- **Scaling:** vertical (resize the VM) and simple horizontal split later (move Postgres to a managed instance, add a second app node behind a load balancer). Single-VM failover is manual; a second small VM with a replica is possible but adds ops work. Redis and app compete for the same RAM/CPU.
- **Risk:** you own patching, TLS, firewall, disk, Postgres backups and monitoring. One VM is still a single point of failure unless backups are tested off-box. Secrets live in `.env` on the host and must be protected. In exchange, the platform is simple, predictable and easy to debug with the same commands as local.

## Option C — managed container service

App and worker on AWS ECS Fargate, Azure Container Apps or Google Cloud Run, with managed Postgres (Amazon RDS, Azure Database for PostgreSQL or Cloud SQL) and managed Redis (ElastiCache, Azure Cache for Redis or Memorystore). Images are pushed to a registry (ECR, ACR, Artifact Registry) by CI.

- **Cost:** the highest at course scale. Example order of magnitude on AWS: Fargate for 2 small tasks (~0.5 vCPU, 1 GB each) ~$25–40/month, RDS Postgres `db.t4g.micro` ~$15–20/month plus storage/backups, ElastiCache Redis ~$12–20/month, NAT gateway/load balancer/data transfer ~$20–35/month → roughly **$70–120+/month**. Azure Container Apps and Google Cloud Run can scale to zero and may sit lower (~$40–80/month), but managed Postgres and Redis still dominate the bill.
- **Scaling:** the strongest. Scale app and worker tasks independently on CPU/requests, rolling deploys with health checks, managed Postgres/Redis replicas, automatic restarts and multi-zone availability. Scale-to-zero hurts the payment API: cold starts and in-flight payment timeouts make it a poor fit for the app task; better to keep a minimum of one task.
- **Risk:** lowest operational risk for infrastructure (provider handles patching, backups, failover) but highest complexity and lock-in: IAM, VPC/networking, secret manager, registry, separate services per component, and cloud-specific config. Costs can spike silently (NAT gateway, logs, cross-AZ traffic). Two Postgres connections from app and worker must be pooled carefully. The internal reconciliation endpoint needs private networking so it is not public.

## Comparison at a glance

| | Local compose | Single VM + compose | Managed containers |
| --- | --- | --- | --- |
| Cost / month | ~$0 | ~$5–25 | ~$70–120+ |
| Scaling | Manual, one machine | Vertical; manual multi-node | Automatic per service, multi-zone |
| Availability | None (single laptop) | Low; manual restore from backup | High; managed HA, health-based restarts |
| Ops effort | Very low | Medium (OS, TLS, backups) | Medium-high (cloud wiring) but low server upkeep |
| Rollback | `deploy-local.sh rollback`, tested in CI | Same script or image tag rollback on the VM | Re-deploy previous image/task definition |
| Fit for PayLink | Grading, demo, team dev | Small pilot / staging | Production with real traffic |

**Choice for this project:** keep local compose as the required deliverable and CI deploy target. If PayLink went live for a small pilot, move to the single VM with off-box Postgres backups first; move to managed containers only when traffic or uptime needs justify the cost and cloud complexity.
