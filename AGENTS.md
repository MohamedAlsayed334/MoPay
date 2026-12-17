# AGENTS.md — MoPay / PayLink Phase 1

Instructions for humans and AI agents working in this repository.

## Project

PayLink is an Egyptian bill-payment backend: customers pay electricity, water, mobile and internet bills from a wallet. Phase 1 is a foundation (requirements pack, 5 design diagrams, DevOps, prompt log). Correctness under failure — timeouts, duplicates, concurrency, no lost or double-charged money — is the point of the assignment.

- Stack is fixed: **NestJS** (TypeScript), **Node 24**, **PostgreSQL 17**, Docker Compose, GitHub Actions.
- Phase 1 app is deliberately minimal: `GET /health` only. It does not connect to the database yet.
- `docs/team-notes.md` holds the locked decisions and handoff notes. Read it before changing anything.
- Do not write Person A's requirements text or Person B's diagrams. Do not create the `phase-1` tag until the PDF is committed, CI is green and the prompt log has at least 5 rows.

## Layout

```
docs/
  requirements.md       Person A
  design/               Person B — 5 diagrams
  prompt-log.md         everyone — one row per AI interaction
  team-notes.md         decisions + handoff
src/                    NestJS app
test/                   tests
.github/workflows/ci.yml
Dockerfile
docker-compose.yml
```

## Working rules

- `main` is protected: changes arrive via PR, need one approving review from someone with write access, and the `build` CI check must pass.
- Never paste real passwords, tokens or personal data into AI tools or committed files. Use `.env.example` placeholders and an untracked `.env`.
- Never add AI co-author trailers or attribution footers to commits (no `Co-authored-by:` for OpenCode/Codebuff/Claude/Copilot/etc., no "Generated with ..." lines). The human author is the sole commit author.
- Markdown is the source of truth for docs. The PDF and DOCX are exported from it and committed in `docs/`; re-export them after any docs change.
- Append a row to `docs/prompt-log.md` immediately after any AI interaction that affects a deliverable.

## Follow Conventional Commits: `<type>(<optional scope>): <summary>`

- Allowed types:
  - `feat` — new feature
  - `fix` — bug fix
  - `refactor` — code change that is neither feat nor fix
  - `docs` — documentation only
  - `test` — adding or fixing tests
  - `chore` — tooling, config, dependencies, housekeeping
  - `perf` — performance improvement
  - `style` — formatting, whitespace, no logic change
  - `build` — build system or dependency changes
  - `ci` — CI/CD configuration changes
  - `revert` — revert of a previous commit
- Scope: short lowercase noun for the affected area (`api`, `ui`, `db`, `auth`...). Omit if hard to name.
- Summary line: imperative mood ("add", not "added"), lowercase start, no trailing period, max ~72 chars.
- Body (optional, separated by a blank line): what and why, not how. Wrap at ~72 chars.
- Breaking changes: add `!` after type (e.g. `feat!:` change public API response shape) and a `BREAKING CHANGE:` footer describing the migration.
- Reference issues in the footer/trailer when applicable: `Closes #42`, `Refs #17`.
- Never commit secrets, generated files, or unrelated changes in the same commit.
- One logical change per commit — don't mix unrelated refactors into a feature commit.

## Agent skills

### Issue tracker

Issues live in this repo's GitHub Issues. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `CONTEXT.md` at the repo root plus `docs/adr/`. See `docs/agents/domain.md`.
