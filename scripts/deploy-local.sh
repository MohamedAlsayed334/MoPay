#!/usr/bin/env bash
# Local deploy/rollback helper shared by the main-branch CI job and the
# runbook in docs/deploy-runbook.md. Uses the checkout's Compose files, so
# CI's ECR image override is picked up through COMPOSE_FILE automatically.
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

APP_PORT="${APP_PORT:-3000}"
HEALTH_URL="${HEALTH_URL:-http://localhost:${APP_PORT}/health}"
HEALTH_TIMEOUT_S="${HEALTH_TIMEOUT_S:-60}"
STATE_FILE="${DEPLOY_STATE_FILE:-.deploy-ref}"

usage() {
  cat <<'USAGE'
Usage: scripts/deploy-local.sh <command> [ref]

  deploy [ref]     build and start the full stack, then poll /health for up
                   to HEALTH_TIMEOUT_S seconds (default 60). On success the
                   deployed ref is recorded in .deploy-ref.
  rollback [ref]   roll back to <ref> (last recorded ref when omitted):
                   checkout, rebuild, restart and re-check /health.
  selftest         exercise deploy/failed-health/rollback with stubbed
                   docker, curl and git; needs no Docker daemon.
USAGE
}

fail() {
  echo "deploy-local: $*" >&2
  return 1
}

wait_for_health() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT_S))
  while true; do
    if curl -fsS "$HEALTH_URL" 2>/dev/null | grep -q '"status":"ok"'; then
      echo "health check passed: $HEALTH_URL"
      return 0
    fi
    if (( SECONDS >= deadline )); then
      echo "health check did not pass within ${HEALTH_TIMEOUT_S}s" >&2
      return 1
    fi
    sleep 2
  done
}

deploy() {
  local ref
  ref="$(git rev-parse --short HEAD)"
  echo "deploy: building and starting the full stack at $ref"
  docker compose build
  docker compose up -d --wait
  wait_for_health
  printf '%s\n' "$ref" > "$STATE_FILE"
  echo "deploy: $ref is healthy (recorded in $STATE_FILE)"
}

rollback() {
  local ref="${1:-}"
  if [ -z "$ref" ]; then
    ref="$(cat "$STATE_FILE" 2>/dev/null || true)"
  fi
  [ -n "$ref" ] || { fail "rollback needs a ref (or a recorded $STATE_FILE)"; return 1; }
  [ -z "$(git status --porcelain)" ] || {
    fail "rollback requires a clean working tree; commit or stash local changes"
    return 1
  }

  echo "rollback: restoring $ref"
  git checkout --detach "$ref"
  docker compose build
  docker compose up -d --wait
  wait_for_health
  printf '%s\n' "$ref" > "$STATE_FILE"
  echo "rollback: $ref is healthy again"
}

selftest() {
  local tmp stub
  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' RETURN
  mkdir -p "$tmp/bin" "$tmp/scripts"
  cp "$0" "$tmp/scripts/deploy-local.sh"
  chmod +x "$tmp/scripts/deploy-local.sh"

  cat > "$tmp/bin/git" <<'STUB'
#!/usr/bin/env bash
case "${1:-}" in
  rev-parse) echo "${FAKE_REF:-aaa1111}" ;;
  status) : ;;
  checkout) echo "git $*" >> "$FAKE_LOG" ;;
  *) echo "unexpected git invocation: $*" >&2; exit 1 ;;
esac
STUB
  cat > "$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
STUB
  cat > "$tmp/bin/curl" <<'STUB'
#!/usr/bin/env bash
if [ "${FAKE_BAD_DEPLOY:-0}" = 1 ]; then
  echo '{"status":"error"}'
else
  echo '{"status":"ok"}'
fi
STUB
  for stub in "$tmp/bin/"*; do chmod +x "$stub"; done

  export PATH="$tmp/bin:$PATH"
  export FAKE_LOG="$tmp/calls.log"
  export HEALTH_URL="http://fake/health"
  export HEALTH_TIMEOUT_S=2

  FAKE_REF=aaa1111 "$tmp/scripts/deploy-local.sh" deploy
  [ "$(cat "$tmp/.deploy-ref")" = aaa1111 ] ||
    { fail "selftest: successful deploy did not record the ref"; return 1; }

  if FAKE_BAD_DEPLOY=1 FAKE_REF=bbb2222 "$tmp/scripts/deploy-local.sh" deploy; then
    fail "selftest: a bad deploy must fail the health check"
    return 1
  fi
  [ "$(cat "$tmp/.deploy-ref")" = aaa1111 ] ||
    { fail "selftest: a bad deploy overwrote the last good ref"; return 1; }

  "$tmp/scripts/deploy-local.sh" rollback aaa1111
  grep -q 'checkout --detach aaa1111' "$FAKE_LOG" ||
    { fail "selftest: rollback did not check out the previous ref"; return 1; }
  [ "$(cat "$tmp/.deploy-ref")" = aaa1111 ] ||
    { fail "selftest: rollback did not record the restored ref"; return 1; }

  echo "deploy-local selftest passed (deploy, failed health, rollback)"
}

case "${1:-}" in
  deploy) shift; deploy "$@" ;;
  rollback) shift; rollback "$@" ;;
  selftest) selftest ;;
  *) usage; exit 1 ;;
esac
