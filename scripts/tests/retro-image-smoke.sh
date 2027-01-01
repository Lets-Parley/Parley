#!/usr/bin/env bash
# Run on a GitHub Linux runner with the web lockfile and Chromium installed.
set -euo pipefail
overlay=$(mktemp)
export POSTGRES_PASSWORD=smoke BASE_URL=http://127.0.0.1:8080
export RETRO_IMAGE=${1:?pass an image tag or attested digest}
cat >"$overlay" <<'YAML'
services:
  app:
    image: ${RETRO_IMAGE}
    pull_policy: missing
    environment:
      WHITEBOARD_ENABLED: "true"
    mem_limit: 1g
    pids_limit: 128
  db:
    mem_limit: 1g
    pids_limit: 128
YAML
compose=(docker compose --env-file /dev/null -p "retro-smoke-$$" -f docker-compose.yml -f docker-compose.ci.yml -f "$overlay")
cleanup() {
  "${compose[@]}" down -v >/dev/null
  rm -f "$overlay"
}
trap cleanup EXIT
"${compose[@]}" up -d --wait --wait-timeout 120
sudo systemd-run --quiet --wait --pipe --collect --uid="$(id -u)" \
  --working-directory="$PWD" --setenv="HOME=$HOME" -p MemoryMax=4G -p TasksMax=256 \
  "$(command -v node)" web/scripts/retro-smoke.mjs "$BASE_URL"
sudo systemd-run --quiet --wait --pipe --collect --uid="$(id -u)" \
  --working-directory="$PWD" --setenv="HOME=$HOME" -p MemoryMax=4G -p TasksMax=256 \
  "$(command -v node)" web/scripts/board-smoke.mjs "$BASE_URL"
