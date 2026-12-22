#!/usr/bin/env bash
set -euo pipefail
export COFFEE_IMAGE=${1:?image required} POSTGRES_PASSWORD=smoke
export BASE_URL=http://127.0.0.1:8080
export COMPOSE_PROJECT_NAME="coffee-$$"
overlay=$(mktemp)
export COMPOSE_FILE="docker-compose.yml:docker-compose.ci.yml:$overlay"
trap 'docker compose down -v >/dev/null; rm -f "$overlay"' EXIT
cat >"$overlay" <<'YAML'
services:
  app:
    image: ${COFFEE_IMAGE}
    pull_policy: missing
    mem_limit: 1g
    pids_limit: 128
    environment:
      PLUGIN_TRUSTED_KEYS: ${PLUGIN_TRUSTED_KEYS:-}
      PLUGIN_ALLOW_UNSIGNED: ${PLUGIN_ALLOW_UNSIGNED:-false}
  db:
    mem_limit: 1g
    pids_limit: 128
YAML
docker compose up -d --wait db
gateway=$(docker network inspect "${COMPOSE_PROJECT_NAME}_default" --format '{{(index .IPAM.Config 0).Gateway}}')
sudo systemd-run --quiet --wait --pipe --collect --uid="$(id -u)" \
  --working-directory="$PWD" --setenv="HOME=$HOME" --setenv="PATH=$PATH" \
  --setenv="COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME" --setenv="COMPOSE_FILE=$COMPOSE_FILE" \
  --setenv="COFFEE_IMAGE=$COFFEE_IMAGE" --setenv="POSTGRES_PASSWORD=$POSTGRES_PASSWORD" \
  --setenv="BASE_URL=$BASE_URL" -p MemoryMax=4G -p TasksMax=256 \
  "$(command -v node)" web/scripts/coffee-smoke.mjs "$gateway" "$2" "${3:-}"
