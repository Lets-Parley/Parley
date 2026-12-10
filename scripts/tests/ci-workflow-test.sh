#!/usr/bin/env bash
# Pins the docker smoke: it has to bring the service up through the operator
# compose file (hardening keys included) and fail if the container never
# becomes healthy. `docker run` skips read_only / cap_drop / no-new-privileges
# and never consults a healthcheck.
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
workflow="$repo_root/.github/workflows/ci.yml"
compose="$repo_root/docker-compose.yml"

job_block() {
  local job=$1
  awk -v job="$job" '
    $0 == "  " job ":" { in_job = 1; print; next }
    in_job && /^  [a-zA-Z_-]+:/ { exit }
    in_job { print }
  ' "$workflow"
}

docker_block=$(job_block docker)
test -n "$docker_block"

# The smoke step, not the whole job: later steps export the image with
# `docker save` and must not be mistaken for the up path.
smoke_block=$(printf '%s\n' "$docker_block" | awk '
  /name: Smoke test first run/ { in_smoke = 1; print; next }
  in_smoke && /^      - name:/ { exit }
  in_smoke { print }
')
test -n "$smoke_block"
active_smoke=$(printf '%s\n' "$smoke_block" | grep -v '^[[:space:]]*#')

printf '%s\n' "$active_smoke" | grep -Eq 'docker compose .*[[:space:]]up([ [:space:]]|$)' \
  || { echo "docker smoke does not use docker compose up" >&2; exit 1; }

if printf '%s\n' "$active_smoke" | grep -Eq '^[[:space:]]*docker run( |$)'; then
  echo "docker smoke still uses docker run; it must go through compose so hardening keys apply" >&2
  exit 1
fi

# The operator file, not an inline substitute that could drop the keys.
# The overlay only retags the app image; hardening still comes from the
# operator file.
printf '%s\n' "$active_smoke" | grep -Fq 'docker-compose.yml' \
  || { echo "docker smoke does not pass docker-compose.yml to compose" >&2; exit 1; }
printf '%s\n' "$active_smoke" | grep -Fq 'docker-compose.ci.yml' \
  || { echo "docker smoke does not apply docker-compose.ci.yml (local image overlay)" >&2; exit 1; }

# --wait fails the step if a healthcheck never passes. A curl retry loop
# would stay green on a container that is running but never healthy.
printf '%s\n' "$active_smoke" | grep -Fq -- '--wait' \
  || { echo "docker smoke does not wait for a healthy container" >&2; exit 1; }

# Hardening keys live on the compose file compose up actually loads.
# Comment lines are stripped first: a token that only survives as a remark
# with the instruction deleted is not an instruction.
active_compose=$(grep -v '^[[:space:]]*#' "$compose")
app_block=$(printf '%s\n' "$active_compose" | awk '
  $0 == "  app:" { in_app = 1; print; next }
  in_app && /^  [a-zA-Z0-9_-]+:/ { exit }
  in_app { print }
')
test -n "$app_block"
printf '%s\n' "$app_block" | grep -Eq '^[[:space:]]+read_only: true$' \
  || { echo "compose app service is missing read_only: true" >&2; exit 1; }
printf '%s\n' "$app_block" | grep -Fq 'cap_drop: [ALL]' \
  || { echo "compose app service is missing cap_drop: [ALL]" >&2; exit 1; }
printf '%s\n' "$app_block" | grep -Fq 'no-new-privileges:true' \
  || { echo "compose app service is missing no-new-privileges:true" >&2; exit 1; }
printf '%s\n' "$app_block" | grep -Fq '/parley", "-healthcheck' \
  || { echo "compose app service is missing the /parley -healthcheck probe" >&2; exit 1; }

overlay="$repo_root/docker-compose.ci.yml"
test -f "$overlay"
active_overlay=$(grep -v '^[[:space:]]*#' "$overlay")
printf '%s\n' "$active_overlay" | grep -Eq '^[[:space:]]+image: parley:ci$' \
  || { echo "docker-compose.ci.yml must set image: parley:ci" >&2; exit 1; }
if printf '%s\n' "$active_overlay" | grep -Eq 'read_only:[[:space:]]*false'; then
  echo "docker-compose.ci.yml must not disable read_only" >&2
  exit 1
fi
if printf '%s\n' "$active_overlay" | grep -Eq 'cap_drop:'; then
  echo "docker-compose.ci.yml must not replace app cap_drop" >&2
  exit 1
fi

queue_fixtures=$(mktemp -d)
trap 'rm -rf "$queue_fixtures"' EXIT
export CI_QUEUE_FIXTURES="$queue_fixtures"
cat > "$queue_fixtures/curl" <<'MOCK'
#!/usr/bin/env bash
if [[ -n "${CI_QUEUE_TEST_CURL_STATUS:-}" ]]; then
  exit "$CI_QUEUE_TEST_CURL_STATUS"
fi
case ${!#} in
  */actions/workflows/ci.yml/runs\?event=merge_group\&head_sha="$GITHUB_SHA"\&per_page=100)
    cat "$CI_QUEUE_FIXTURES/runs.json" ;;
  */actions/runs/42/attempts/2/jobs\?per_page=100)
    cat "$CI_QUEUE_FIXTURES/jobs.json" ;;
  *) exit 22 ;;
esac
MOCK
chmod +x "$queue_fixtures/curl"
export GITHUB_API_URL=https://api.github.com GITHUB_REPOSITORY=example/Parley GITHUB_REPOSITORY_ID=123
export GITHUB_SHA=b54b01afdc8e8ee667edbe24599ed921387ca297 CI_QUEUE_TOKEN=fixture
runs=$(jq -n --arg sha "$GITHUB_SHA" '{
  total_count: 1, workflow_runs: [{
    id: 42, run_attempt: 2, event: "merge_group", head_sha: $sha,
    created_at: "2026-12-10T17:21:42Z", head_branch: "gh-readonly-queue/main/pr-1116-base",
    repository: {id: 123}, head_repository: {id: 123},
    status: "completed", conclusion: "success"
  }]
}')
jobs=$(jq -n --arg sha "$GITHUB_SHA" '{
  total_count: 1, jobs: [{
    name: "required / gate", run_id: 42, run_attempt: 2, head_sha: $sha,
    status: "completed", conclusion: "success"
  }]
}')
check_lookup() {
  actual=$(PATH="$queue_fixtures:$PATH" bash "$repo_root/scripts/check-ci-queue-coverage.sh" 2>"$queue_fixtures/log")
  if [[ "$actual" != "$1" ]]; then
    cat "$queue_fixtures/log" >&2
    echo "expected queue run ID '$1', got '$actual'" >&2
    exit 1
  fi
}
printf '%s\n' "$runs" > "$queue_fixtures/runs.json"
printf '%s\n' "$jobs" > "$queue_fixtures/jobs.json"
check_lookup 42
for bad_run in '.workflow_runs[0].head_sha = "wrong"' \
  '.workflow_runs[0].head_branch = "gh-readonly-queue/main-staging/pr-1"' \
  '.workflow_runs[0].repository.id = 456' '.workflow_runs[0].head_repository.id = 456' \
  '.workflow_runs[0].event = "pull_request"' '.total_count = 2' \
  '.total_count = 0 | .workflow_runs = []' \
  '.workflow_runs += [(.workflow_runs[0] | .id = 43 | .status = "in_progress")] | .total_count = 2'; do
  jq "$bad_run" <<< "$runs" > "$queue_fixtures/runs.json"
  check_lookup ''
done
printf '%s\n' "$runs" > "$queue_fixtures/runs.json"
for bad_gate in '.jobs[0].run_attempt = 1' '.jobs[0].run_id = 41' \
  '.jobs[0].head_sha = "wrong"' '.jobs[0].conclusion = "skipped"' \
  '.jobs[0].name = "other"' '.jobs += .jobs | .total_count = 2'; do
  jq "$bad_gate" <<< "$jobs" > "$queue_fixtures/jobs.json"
  check_lookup ''
done
printf '{\n' > "$queue_fixtures/jobs.json"
check_lookup ''
CI_QUEUE_TEST_CURL_STATUS=22 check_lookup ''
CI_QUEUE_TEST_CURL_STATUS=28 check_lookup ''

gate=$(job_block gate)
lookup=$(job_block queue-coverage)
proof=$(sed -n 's/^          REUSE_QUEUE: ${{ \(.*\) }}$/\1/p' <<< "$gate")
test -n "$proof"
grep -Fxq "    if: github.event_name == 'push' && github.ref == 'refs/heads/main'" <<< "$lookup"
test "$(grep -Fc "if: github.run_attempt == '1'" <<< "$lookup")" -eq 2
test "$(grep -Fc 'continue-on-error: true' <<< "$lookup")" -eq 2
grep -Fq "steps.checkout.outcome == 'success'" <<< "$lookup"
grep -Fq "steps.lookup.outcome == 'success'" <<< "$lookup"
grep -Fxq '    if: always()' <<< "$gate"
gate_jobs=$(sed -n 's/^    needs: \[\(.*\)\]$/\1/p' <<< "$gate" | tr -d ' ' | tr ',' '\n')
test "$(wc -l <<< "$gate_jobs")" -eq 16
grep -Fxq queue-coverage <<< "$gate_jobs"
for job in $gate_jobs; do
  case "$job" in queue-coverage|docker|container-scan) continue ;; esac
  block=$(job_block "$job")
  grep -Fxq '    needs: queue-coverage' <<< "$block"
  expected_if="    if: \${{ !cancelled() && !($proof) }}"
  grep -Fxq "$expected_if" <<< "$block"
done

gate_script=$(sed -n '/^        run: |$/,$ { /^        run: |$/d; s/^          //p; }' <<< "$gate")
all_success=$(jq -Rn '[inputs | {key: ., value: {result: "success"}}] | from_entries' <<< "$gate_jobs")
reused=$(jq 'with_entries(if .key == "docker" or .key == "container-scan" or .key == "queue-coverage"
  then . else .value.result = "skipped" end)' <<< "$all_success")

REUSE_QUEUE=false JOB_RESULTS="$all_success" bash -e -c "$gate_script" >/dev/null
REUSE_QUEUE=true JOB_RESULTS="$reused" bash -e -c "$gate_script" >/dev/null

expect_gate_failure() {
  if REUSE_QUEUE="$1" JOB_RESULTS="$2" bash -e -c "$gate_script" >/dev/null 2>&1; then
    echo 'CI gate accepted an unexpected job result' >&2
    exit 1
  fi
}
expect_gate_failure false "$reused"
expect_gate_failure true "$all_success"
expect_gate_failure false "$(jq '."container-scan".result = "failure"' <<< "$all_success")"
expect_gate_failure true "$(jq '."container-scan".result = "failure"' <<< "$reused")"
expect_gate_failure false "$(jq 'del(."container-scan")' <<< "$all_success")"
expect_gate_failure true "$(jq 'del(."guard-mutation")' <<< "$reused")"
expect_gate_failure true "$(jq '.future_job.result = "skipped"' <<< "$reused")"

echo "ci workflow checks passed"
