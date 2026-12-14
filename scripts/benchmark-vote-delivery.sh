#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."
export GOMAXPROCS=4
build_dir=$(mktemp -d)
trap 'rm -rf "$build_dir"' EXIT

(cd web && npm ci && npm run build) >&2
go build -p 1 -o "$build_dir/parley" ./cmd/parley
go build -p 1 -o "$build_dir/votebench" ./internal/votebench
"$build_dir/votebench" "$@" -parley "$build_dir/parley"
