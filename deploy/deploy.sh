#!/usr/bin/env bash
# Staging/production deploy on OVH, run by the self-hosted runner from .github/workflows/deploy.yml.
# Syncs the checkout, builds the image, starts the stack (migrate runs first), checks
# health locally and through Angie, and rolls back to the previous image on failure.
set -euo pipefail

APP_VERSION="${APP_VERSION:?APP_VERSION (git SHA) is required}"
DEPLOY_DIR="${DEPLOY_DIR:-/home/ubuntu/apps/tools/tg-autoposter}"
PUBLIC_URL="${PUBLIC_URL:-https://tg.vechkasov.ru}"
READY_TIMEOUT_S="${READY_TIMEOUT_S:-60}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-tg-autoposter}"
HTTP_HOST_PORT="${HTTP_HOST_PORT:-}"
IMAGE_NAME="${IMAGE_NAME:-${COMPOSE_PROJECT}-app}"
IMAGE="$IMAGE_NAME"
export IMAGE_NAME
SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"

log() { printf '%s [deploy] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }

compose() {
  HTTP_HOST_PORT="$(host_port)"
  export HTTP_HOST_PORT
  docker compose -p "$COMPOSE_PROJECT" -f docker/compose.yml --env-file .env "$@"
}

host_port() {
  if [[ -n "$HTTP_HOST_PORT" ]]; then
    printf '%s' "$HTTP_HOST_PORT"
    return
  fi
  local port
  port=$(grep -E '^HTTP_HOST_PORT=' "$DEPLOY_DIR/.env" 2> /dev/null | tail -n 1 | cut -d= -f2- || true)
  printf '%s' "${port:-3460}"
}

wait_ready() {
  local url
  url="http://127.0.0.1:$(host_port)/readyz"
  local deadline=$((SECONDS + READY_TIMEOUT_S))
  while ((SECONDS < deadline)); do
    if curl -fsS --max-time 3 "$url" > /dev/null 2>&1; then
      log "ready: $url"
      return 0
    fi
    sleep 2
  done
  log "not ready after ${READY_TIMEOUT_S}s: $url"
  return 1
}

public_version_matches() {
  local expected="$1" body version
  body=$(curl -fsS --max-time 10 "$PUBLIC_URL/healthz") || {
    log "public health check failed: $PUBLIC_URL/healthz"
    return 1
  }
  version=$(jq -r '.version // empty' <<< "$body")
  if [[ "$version" != "$expected" ]]; then
    log "public version mismatch: expected $expected, got ${version:-<none>}"
    return 1
  fi
  log "public health ok: $PUBLIC_URL/healthz version=$version"
}

show_logs() {
  log "last container logs:"
  compose logs --no-color --tail 100 || true
}

rollback() {
  local previous_version
  if ! docker image inspect "$IMAGE:previous" > /dev/null 2>&1; then
    log "no previous image to roll back to"
    return 1
  fi
  previous_version=$(cat .deployed-version 2> /dev/null || echo previous)
  log "rolling back to $IMAGE:previous (version $previous_version)"
  docker tag "$IMAGE:previous" "$IMAGE:latest"
  APP_VERSION="$previous_version" IMAGE_TAG=latest compose up -d --no-build --remove-orphans
  wait_ready && log "rollback complete"
}

fail() {
  log "deploy failed: $*"
  show_logs
  rollback || log "rollback failed or not possible"
  exit 1
}

log "deploying version $APP_VERSION to $DEPLOY_DIR (project $COMPOSE_PROJECT, port $(host_port))"
[[ -f "$DEPLOY_DIR/.env" ]] || {
  log "missing $DEPLOY_DIR/.env (restore it from bb env-catalog: TG_AUTOPOSTER_STAGING_ENV or TG_AUTOPOSTER_PRODUCTION_ENV)"
  exit 1
}

log "syncing source"
rsync -a --delete \
  --exclude .git \
  --exclude .env \
  --exclude .deployed-version \
  --exclude node_modules \
  "$SOURCE_DIR/" "$DEPLOY_DIR/"
cd "$DEPLOY_DIR"

if docker image inspect "$IMAGE:latest" > /dev/null 2>&1; then
  log "keeping current image as $IMAGE:previous"
  docker tag "$IMAGE:latest" "$IMAGE:previous"
fi

log "building image"
APP_VERSION="$APP_VERSION" IMAGE_TAG=latest compose build || fail "image build"

log "starting stack (migrate runs before the app services)"
APP_VERSION="$APP_VERSION" IMAGE_TAG=latest compose up -d --no-build --remove-orphans ||
  fail "compose up (see migrate logs)"

wait_ready || fail "readiness"
public_version_matches "$APP_VERSION" || fail "public health check"

printf '%s\n' "$APP_VERSION" > .deployed-version
log "deploy complete: version $APP_VERSION"
compose ps --format '{{.Service}} {{.State}} {{.Status}}'
