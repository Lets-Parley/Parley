#!/usr/bin/env bash
# Run the chart publish step itself against a stubbed helm and sleep: the push
# of the one packaged chart is retried, and running out of attempts fails.
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
step=$(awk '
  /^      - name: Publish chart for the verified image$/ { in_step = 1; next }
  in_step && /^        run: \|$/ { in_run = 1; next }
  in_run && /^          / { sub(/^          /, ""); print; next }
  in_run { exit }
' "$repo_root/.github/workflows/release.yml")
test -n "$step"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin" "$work/deploy/charts/parley"
printf 'version: 0.0.0\nappVersion: "0.0.0"\n' >"$work/deploy/charts/parley/Chart.yaml"
cat >"$work/bin/helm" <<'STUB'
#!/usr/bin/env bash
echo "$*" >>"$CALLS"
if [ "$1" = push ] && [ "$(grep -c '^push ' "$CALLS")" -le "$FAILURES" ]; then
  echo "stub push error" >&2
  exit 1
fi
STUB
cat >"$work/bin/sleep" <<'STUB'
#!/usr/bin/env bash
echo "sleep $*" >>"$CALLS"
STUB
chmod +x "$work/bin/helm" "$work/bin/sleep"

fail() {
  echo "$1" >&2
  cat "$work/calls" "$work/log" >&2
  exit 1
}

# run_step FAILURES: the first FAILURES pushes fail. Sets status.
run_step() {
  : >"$work/calls"
  status=0
  (cd "$work" && PATH="$work/bin:$PATH" CALLS="$work/calls" FAILURES="$1" \
    VERSION=1.2.3 RAW_OWNER=Example REGISTRY_TOKEN=fixture-token GITHUB_ACTOR=tester \
    timeout 20 bash -e -c "$step") >"$work/log" 2>&1 || status=$?
}

count() {
  grep -c "^$1 " "$work/calls" || true
}

run_step 4
test "$status" -eq 0 || fail "a push that succeeds on the fifth attempt failed the step"
test "$(count push)" -eq 5 || fail "expected 5 push attempts"
test "$(count package)" -eq 1 || fail "the chart must be packaged once, not per attempt"
test "$(grep '^push ' "$work/calls" | sort -u | wc -l)" -eq 1 || fail "attempts pushed different arguments"

run_step 0
test "$status" -eq 0 || fail "a first-time push failed the step"
test "$(count push)" -eq 1 || fail "a successful push was repeated"
test "$(count sleep)" -eq 0 || fail "a successful push waited"

run_step 1000
test "$status" -ne 0 || fail "the step exited 0 after every push failed"
test "$(count push)" -eq 5 || fail "expected the step to stop after 5 attempts"
test "$(grep -c 'stub push error' "$work/log")" -eq 5 || fail "helm's error is not shown for every attempt"
awk '$1 == "sleep" { if ($2 <= last) bad = 1; last = $2; n++ } END { exit !(n == 4 && !bad) }' \
  "$work/calls" || fail "expected 4 growing waits"
if grep -q fixture-token "$work/log"; then fail "the registry token was printed"; fi

echo "release chart push checks passed"
