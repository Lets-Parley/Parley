#!/usr/bin/env bash
# Exercise the real harness with tiny source trees and a fake Go runner.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/../.." && pwd)
test_root=$(mktemp -d)
trap 'rm -rf "$test_root"' EXIT
mkdir -p "$test_root/scripts" "$test_root/bin"
# Keep the harness implementation, replacing only its mutation catalog. Cut at
# the first case, not a named one, so a case added above it never runs here.
sed '/^mutate /,$d' "$repo_root/scripts/guard-mutation.sh" >"$test_root/scripts/guard-mutation.sh"
for tree in internal/session internal/plugin internal/plugin/bundle internal/api internal/api/custody internal/store web/src cmd/parley internal/standup internal/poker internal/poker/publication; do
    mkdir -p "$test_root/$tree"
done
for tree in internal/plugin internal/api internal/poker; do
    echo pristine >"$test_root/$tree/guard.go"
done
# `go test -c -o <out>` records the build and writes a stand-in binary whose
# verdict is fixed by the tree as it stood at build time, as a real one's is.
cat >"$test_root/bin/go" <<'RUNNER'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1 $2 $3" == "test -c -o" ]] || { echo "unexpected go $*" >&2; exit 2; }
echo compile >>"$CALLS"
verdict() {
    if grep -q broken internal/plugin/guard.go; then
        grep -q broken internal/poker/guard.go || { echo 'exit 0'; return; }
        echo 'echo atomic >>"$CALLS"; exit 1'
        return
    fi
    if grep -q broken internal/api/guard.go; then
        echo 'echo api-mutant >>"$CALLS"; exit 1'
        return
    fi
    grep -qx pristine internal/poker/guard.go || { echo 'exit 1'; return; }
    echo 'echo baseline >>"$CALLS"'
}
printf '#!/usr/bin/env bash\n%s\n' "$(verdict)" >"$4"
chmod +x "$4"
RUNNER
chmod +x "$test_root/bin/go"
cat >>"$test_root/scripts/guard-mutation.sh" <<'CASES'
mutate atomic TestGuard guard.go pristine broken ../poker/guard.go pristine broken
target internal/api
mutate next TestGuard guard.go pristine broken
target internal/poker/publication
mutate nested TestGuard ../../plugin/guard.go pristine broken ../../poker/guard.go pristine broken
target internal/api
mutate after-nested TestGuard guard.go pristine broken
[[ "$checked" == 4 && "$harness_failures" == 0 && "$failures" == 0 ]]
CASES
export CALLS="$test_root/calls"
PATH="$test_root/bin:$PATH" bash "$test_root/scripts/guard-mutation.sh"
# One pristine build per package: after-nested reuses internal/api's.
printf '%s\n' compile baseline compile atomic \
    compile baseline compile api-mutant \
    compile baseline compile atomic \
    baseline compile api-mutant >"$test_root/expected"
cmp "$test_root/expected" "$test_root/calls"
for tree in internal/plugin internal/api internal/poker; do
    grep -qx pristine "$test_root/$tree/guard.go"
done
echo 'PASS: cross-tree baselines, atomic mutants, compile gates, and cleanup'

# A failed copy must prevent a baseline and reject the run, including at exit.
sed '/^mutate /,$d' "$repo_root/scripts/guard-mutation.sh" >"$test_root/scripts/guard-mutation.sh"
cat >>"$test_root/scripts/guard-mutation.sh" <<'CASES'
cp() { return 1; }
mutate unrestorable TestGuard guard.go pristine broken
[[ "$harness_failures" == 1 && "$checked" == 1 ]]
CASES
: >"$test_root/calls"
if PATH="$test_root/bin:$PATH" bash "$test_root/scripts/guard-mutation.sh" >"$test_root/error" 2>&1; then
    echo 'FAIL: restoration error accepted' >&2
    exit 1
fi
grep -q 'could not restore pristine source trees' "$test_root/error"
[[ ! -s "$test_root/calls" ]]
echo 'PASS: restoration failures reject the run before testing'

# A shard scores every GUARD_SHARDS-th mutation and nothing else.
sed '/^mutate /,$d' "$repo_root/scripts/guard-mutation.sh" >"$test_root/scripts/guard-mutation.sh"
cat >>"$test_root/scripts/guard-mutation.sh" <<'CASES'
target internal/api
# first and third name an anchor that is not there: run, they fail the harness.
mutate first TestGuard guard.go no-such-anchor broken
mutate second TestGuard guard.go pristine broken
mutate third TestGuard guard.go no-such-anchor broken
[[ "$seen" == 3 && "$checked" == 1 && "$harness_failures" == 0 && "$failures" == 0 ]]
CASES
: >"$test_root/calls"
GUARD_SHARDS=2 GUARD_SHARD=1 PATH="$test_root/bin:$PATH" bash "$test_root/scripts/guard-mutation.sh" >"$test_root/out"
printf '%s\n' compile baseline compile api-mutant >"$test_root/expected"
cmp "$test_root/expected" "$test_root/calls"
if GUARD_SHARDS=2 GUARD_SHARD=2 bash "$test_root/scripts/guard-mutation.sh" >/dev/null 2>&1; then
    echo 'FAIL: out-of-range shard accepted' >&2
    exit 1
fi
echo 'PASS: shards score only their own mutations and reject a bad index'
