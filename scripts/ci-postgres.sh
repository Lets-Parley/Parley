#!/usr/bin/env bash
# The CI runner pulls service containers before any workflow step can run.
# Start Postgres explicitly so the same pinned image can come from either registry.
set -euo pipefail

pull_postgres() (
  primary=${CI_POSTGRES_IMAGE:?set the digest-pinned CI PostgreSQL image}
  if [[ ! "$primary" =~ ^public\.ecr\.aws/docker/library/postgres@sha256:[0-9a-f]{64}$ ]]; then
    echo "Invalid CI PostgreSQL image pin: $primary" >&2
    exit 1
  fi
  mirror=mirror.gcr.io/library/postgres@${primary#*@}

  # Do not inherit a runner credential store, login, or Docker context.
  export DOCKER_CONFIG
  DOCKER_CONFIG=$(mktemp -d) || exit 1
  trap 'rm -rf -- "$DOCKER_CONFIG"' EXIT
  printf '%s\n' '{"auths":{"public.ecr.aws":{},"mirror.gcr.io":{}}}' > "$DOCKER_CONFIG/config.json" || exit 1

  for ref in "$primary" "$mirror"; do
    if timeout --kill-after=10s 90s docker pull "$ref" >&2; then
      digests=$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$ref") || exit 1
      if ! grep -Fxq -- "$ref" <<<"$digests"; then
        echo "Pulled PostgreSQL image did not record the requested digest: $ref" >&2
        exit 1
      fi
      printf '%s\n' "$ref"
      exit 0
    fi
    echo "Could not pull the pinned PostgreSQL image from ${ref%%/*}" >&2
  done
  echo "Both PostgreSQL registries failed for ${primary#*@}" >&2
  exit 1
)

case ${1:-} in
  pull)
    pull_postgres
    ;;
  start)
    cidfile=${RUNNER_TEMP:?set the runner temp directory}/parley-ci-postgres.cid
    image=$(pull_postgres)
    container=$(docker run --pull=never --detach --cidfile "$cidfile" --publish 5432:5432 \
      --env POSTGRES_USER=test --env POSTGRES_PASSWORD=test --env POSTGRES_DB=test \
      --health-cmd 'pg_isready -U test' --health-interval 5s --health-timeout 3s --health-retries 10 \
      "$image")
    for ((attempt = 0; attempt < 90; attempt++)); do
      status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
      case $status in
        healthy) exit 0 ;;
        unhealthy) break ;;
      esac
      sleep 1
    done
    echo "CI PostgreSQL did not become healthy" >&2
    docker logs "$container" >&2 || true
    exit 1
    ;;
  stop)
    cidfile=${RUNNER_TEMP:?set the runner temp directory}/parley-ci-postgres.cid
    if [[ -s "$cidfile" ]]; then
      docker rm --force --volumes "$(<"$cidfile")" >/dev/null
      rm -- "$cidfile"
    fi
    ;;
  *)
    echo "Usage: $0 {pull|start|stop}" >&2
    exit 2
    ;;
esac
