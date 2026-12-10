#!/usr/bin/env bash
set -euo pipefail

github_api() {
  curl --fail --silent --show-error --max-time 10 \
    --header 'Accept: application/vnd.github+json' \
    --header "Authorization: Bearer ${CI_QUEUE_TOKEN:?}" \
    --header 'X-GitHub-Api-Version: 2026-03-10' \
    "$GITHUB_API_URL/repos/$GITHUB_REPOSITORY/$1"
}

if ! run=$(github_api "actions/workflows/ci.yml/runs?event=merge_group&head_sha=$GITHUB_SHA&per_page=100" |
  jq -ers --arg sha "$GITHUB_SHA" --argjson repo "$GITHUB_REPOSITORY_ID" '
    def positive_integer: type == "number" and . > 0 and . == floor;
    select(length == 1) | .[0]
    | select((.workflow_runs | type) == "array" and .total_count == (.workflow_runs | length))
    | [.workflow_runs[] | select(
        .event == "merge_group" and .head_sha == $sha and
        .repository.id == $repo and .head_repository.id == $repo and
        (.head_branch | startswith("gh-readonly-queue/main/"))
      )]
    | select(all(.[]; (.id | positive_integer) and (.created_at | type == "string")))
    | max_by([.created_at, .id])
    | select(.status == "completed" and .conclusion == "success" and (.run_attempt | positive_integer))
    | [.id, .run_attempt] | @tsv
  '); then
  echo 'No verified same-commit merge-queue run. Running full CI.' >&2
  exit 0
fi
read -r run_id attempt <<< "$run"

if ! github_api "actions/runs/$run_id/attempts/$attempt/jobs?per_page=100" |
  jq -es --arg sha "$GITHUB_SHA" --argjson run_id "$run_id" --argjson attempt "$attempt" '
    select(length == 1) | .[0]
    | select((.jobs | type) == "array" and .total_count == (.jobs | length))
    | [.jobs[] | select(.name == "required / gate")]
    | select(length == 1) | .[0]
    | .run_id == $run_id and .run_attempt == $attempt and .head_sha == $sha and
      .status == "completed" and .conclusion == "success"
  ' >/dev/null; then
  echo 'The merge-queue gate could not be verified. Running full CI.' >&2
  exit 0
fi
printf '%s\n' "$run_id"
