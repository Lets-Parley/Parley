#!/usr/bin/env bash
# shellcheck disable=SC2016
set -euo pipefail

repo_root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd)
workflow="$repo_root/.github/workflows/release.yml"

line_number() {
  pattern=$1
  line=$(awk -v p="$pattern" 'index($0, p) { print NR; exit }' "$workflow")
  test -n "$line"
  printf '%s\n' "$line"
}

# A job is the block from `  name:` until the next top-level job key.
job_block() {
  job=$1
  awk -v job="$job" '
    $0 == "  " job ":" { in_job = 1; print; next }
    in_job && /^  [a-zA-Z_-]+:/ { exit }
    in_job { print }
  ' "$workflow"
}

job_needs() {
  job=$1
  awk -v job="$job" '
    $0 == "  " job ":" { in_job = 1; next }
    in_job && /^  [a-zA-Z_-]+:/ { exit }
    in_job && /^    needs:/ { in_needs = 1; print; next }
    in_needs && /^      - / { print; next }
    in_needs { exit }
  ' "$workflow"
}

require_needs() {
  job=$1
  dep=$2
  needs=$(job_needs "$job")
  test -n "$needs"
  if ! printf '%s\n' "$needs" | grep -F "$dep" >/dev/null; then
    echo "$job needs does not include $dep" >&2
    echo "$needs" >&2
    exit 1
  fi
}

# Assert the whole guarded statement, not its prefix. A comparison line
# must be EXACTLY the comparison and its line continuation; anything
# appended (`|| true`, `&& :`) neuters the check while leaving both the
# substring and the following failure branch intact.
digest_guard() {
  comparison=$1
  # Pass through ENVIRON so `$resolved` in the needle is not expanded by the shell.
  DIGEST_GUARD_WANT="$comparison" awk '
    BEGIN { want = ENVIRON["DIGEST_GUARD_WANT"] }
    { line = $0; sub(/^[[:space:]]+/, "", line); sub(/[[:space:]]+$/, "", line) }
    line == want { seen = NR; next }
    seen == NR - 1 {
      if (line ~ /^\|\| \{ echo .*exit 1; \}$/) ok = 1
    }
    END { print ok+0 }
  ' "$workflow"
}

grep -Fq 'release_commit: ${{ steps.release.outputs.release_commit }}' "$workflow"
# build, publish, sbom, release-assets. This is a count, not a per-job policy: it
# trips when a job stops pinning the validated commit, but a new job that checks
# out some other ref leaves the count untouched. chart deliberately checks out
# the tag, so a blanket per-job assertion would need an allow-list.
checkout_count=$(grep -Fc 'ref: ${{ needs.validate.outputs.release_commit }}' "$workflow")
test "$checkout_count" -eq 9
tag_resolution_count=$(grep -Fc 'git rev-parse "$TAG^{commit}"' "$workflow")
test "$tag_resolution_count" -eq 3
grep -Fq 'STAGING_TAG: staging-${{ github.run_id }}-${{ github.run_attempt }}' "$workflow"
grep -Fq -- '--preserve-digests --all' "$workflow"
grep -Fq 'oci-archive:/release/parley-image.tar "docker://$STAGING_IMAGE:$STAGING_TAG"' "$workflow"
if grep -F 'oci-archive:/release/parley-image.tar "docker://$IMAGE:$VERSION"' "$workflow"; then
  echo "OCI artifact is copied directly to the final version tag" >&2
  exit 1
fi

# Every docker/build-push-action step must stamp the version into the binary,
# so a build-arg mismatch cannot diverge the Go layer cache key and publish a
# differently-built binary than the one that was validated. Count
# per-step rather than counting the two literal strings independently, so a
# newly added build-push-action step with no build-arg is caught too, not
# just edits to the two steps that exist today. A step boundary is a
# top-level list item under `steps:` (a line starting with the same "- "
# indentation the workflow uses); this is indentation-sensitive by design so
# it is tripped by real workflow-structure changes rather than silently
# passing on them, and it is deliberately insensitive to how a step's own
# body is reformatted internally.
build_push_step_count=$(grep -Fc 'uses: docker/build-push-action' "$workflow")
build_push_with_version_count=$(awk '
  /^      - / { if (in_step && uses_build_push && has_version) count++; in_step=1; uses_build_push=0; has_version=0 }
  /uses: docker\/build-push-action/ { uses_build_push=1 }
  /VERSION=\$\{\{ needs\.validate\.outputs\.version \}\}/ { if (in_step) has_version=1 }
  END { if (in_step && uses_build_push && has_version) count++; print count+0 }
' "$workflow")
test "$build_push_step_count" -gt 0
test "$build_push_with_version_count" -eq "$build_push_step_count"

# The SBOM is scanned from the published image, never from a local archive: an
# SBOM naming an artifact nobody can pull is what shipped with v0.4.1.
grep -Fq 'image: ${{ needs.validate.outputs.image }}@${{ steps.platform.outputs.digest }}' "$workflow"
if grep -F 'image: oci-archive:' "$workflow"; then
  echo "SBOM is scanned from a local archive rather than the published image" >&2
  exit 1
fi

# Attaching the deployment manifests must not depend on the SBOM succeeding.
# That coupling is what left v0.4.0 with no release artifacts at all.
# Read the job's whole needs block. Matching only the physical `needs:` line
# lets block-style YAML ("needs:" then "  - sbom") reintroduce the coupling
# without tripping this.
release_assets_needs=$(awk '
  /^  release-assets:/ { in_job = 1; next }
  in_job && /^  [a-zA-Z_-]+:/ { exit }
  in_job && /^    needs:/ { in_needs = 1; print; next }
  in_needs && /^      - / { print; next }
  in_needs { in_needs = 0 }
' "$workflow")
test -n "$release_assets_needs"
if printf '%s' "$release_assets_needs" | grep -F 'sbom' >/dev/null; then
  echo "release-assets depends on the sbom job; an SBOM failure would drop the manifests" >&2
  exit 1
fi

# The artifact the sbom job uploads must be exactly what sbom-assets downloads.
# A typo in either passes every other check here and fails only at run time.
artifact_name_in_job() {
  awk -v job="$1" '
    $0 == "  " job ":" { in_job = 1; next }
    in_job && /^  [a-zA-Z_-]+:/ { exit }
    in_job && /name: release-sbom-/ { sub(/^ *name: */, ""); print; exit }
  ' "$workflow"
}
sbom_upload_name=$(artifact_name_in_job sbom)
sbom_download_name=$(artifact_name_in_job sbom-assets)
test -n "$sbom_upload_name"
test -n "$sbom_download_name"
test "$sbom_upload_name" = "$sbom_download_name"

# A tag cut before the pin bump (v0.13.0) must fail validate, before any job
# that pushes an image can start.
test "$(digest_guard 'test "$pinned" = "$version" '"\\")" -eq 1 \
  || { echo "validate does not refuse a tag whose version.mjs disagrees" >&2; exit 1; }
job_block validate | grep -F 'pinned=$(read_version "$VERSION_FILE")' >/dev/null \
  || { echo "validate does not read version.mjs at the tag" >&2; exit 1; }

compare_line=$(line_number 'test "$actual" = "$expected"')
tag_check_line=$(line_number 'test "$current_commit" = "$VALIDATED_COMMIT"')
promotion_line=$(line_number '--tag "$IMAGE:$VERSION"')
test "$compare_line" -lt "$tag_check_line"
test "$tag_check_line" -lt "$promotion_line"

# `gh release upload` resolves the repository from git unless --repo is given,
# and the sbom-assets job has no checkout — which is exactly how v0.4.2 shipped
# with its SBOMs unattached ("fatal: not a git repository"). Every upload must
# name the repository explicitly, whether or not its job happens to check out.
upload_count=$(grep -Fc 'gh release upload' "$workflow")
upload_with_repo=$(awk '
  /gh release upload/ { in_upload=1; has_repo=0 }
  in_upload && /--repo/ { has_repo=1 }
  in_upload && /--clobber/ { if (has_repo) count++; in_upload=0 }
  END { print count+0 }
' "$workflow")
test "$upload_count" -gt 0
test "$upload_with_repo" -eq "$upload_count"

# The publish receipt is the operator's answer to "did this release actually
# ship anything", so it has to be evidence, not a restatement of the workflow's
# own opinion. Two properties keep it honest: it resolves the image tag to the
# digest that was validated, and it compares them. A receipt that only echoed
# the version would be green on a release whose tag points somewhere else.
grep -Fq 'publish-receipt:' "$workflow"
grep -Fq 'helm show chart' "$workflow"

# Assert the whole guarded statement, not its prefix. `grep -Fq 'test "$resolved"
# = "$DIGEST"'` passes happily on `test ... || true`, which is a one-token edit
# that turns the digest check into a no-op while leaving the substring the guard
# looks for — the check would stay green while every release got a receipt it had
# not earned. So require the comparison to be followed by a failing branch.
# Trailing whitespace is trimmed first so the assertion is about tokens, not
# formatting.
test "$(digest_guard 'test "$resolved" = "$DIGEST" '"\\")" -eq 1

# Every gh release read/write outside a checkout needs --repo, for the same
# reason the uploads do. `gh release edit` and `gh release view` were added
# after that rule was written, so they are asserted by the same shape.
# Comment lines are excluded deliberately: this file's own commentary mentions
# `gh release edit` when explaining why the receipt is careful with notes, and a
# guard that counts prose is a guard that fails for reasons unrelated to the
# property it protects. That mistake was made here twice before it was caught.
for verb in view edit; do
  cmd="gh release $verb"
  cmd_lines=$(grep -F "$cmd" "$workflow" | grep -v '^[[:space:]]*#')
  cmd_count=$(printf '%s\n' "$cmd_lines" | grep -Fc "$cmd")
  test "$cmd_count" -gt 0
  cmd_with_repo=$(printf '%s\n' "$cmd_lines" | grep -Fc -- '--repo "$GITHUB_REPOSITORY"')
  test "$cmd_with_repo" -eq "$cmd_count"
done

# The receipt must be idempotent: a re-run strips the previous one before
# writing a new one, or a second run stacks a second block and the release notes
# grow a contradiction. That takes the marker in two places — the strip and the
# emit — so assert the count, not mere presence. A presence check passes when
# either half is deleted, which is the false green this guard exists to avoid.
# The strip must key on a whole-line match ($0 == m). A substring match deletes
# everything after any prose that merely quotes the marker, and `gh release edit`
# replaces the body wholesale, so that loss is permanent.
grep -Fq 'probe == m && !cut { cut = NR }' "$workflow"
# ...against a trimmed copy of the line, so a marker an editor reformatted is
# still replaced rather than stacked beneath a new receipt.
grep -Fq 'sub(/\r$/, "", probe)' "$workflow"
if grep -Fq "sed '/<!-- parley-publish-receipt -->/,\$d'" "$workflow"; then
  echo "the receipt strip is a substring match again; it must match a whole line" >&2
  exit 1
fi
grep -Fq "printf '<!-- parley-publish-receipt -->" "$workflow"

# A null body renders as the literal word "null" through --jq, which would be
# written into the notes as text on any release that had none.
grep -Fq -e "--json body --jq '.body // \"\"'" "$workflow"

# Every SBOM the sbom job generates must also be uploaded as an artifact and
# attached to the release. A generated-but-unattached SBOM is the v0.4.2
# failure exactly, and it is invisible until someone goes looking for a file
# that was never there.
#
# The four expected files are named rather than derived from the workflow. A
# guard that iterates over whatever the workflow happens to declare passes
# trivially when a format is deleted — it simply stops iterating over it — and
# deleting the CycloneDX steps is precisely the regression this exists to
# catch. The count assertion at the end closes the other direction: a fifth
# format added without an upload trips it.
sbom_output_count=$(grep -Fc 'output-file: /tmp/parley-' "$workflow")
test "$sbom_output_count" -eq 8
for sbom_suffix in .spdx.json -source.spdx.json .cdx.json -source.cdx.json; do
  sbom_path="/tmp/parley-\${{ needs.validate.outputs.tag }}$sbom_suffix"
  # Twice: once as the generator's output-file, once in the artifact path list.
  sbom_refs=$(grep -Fc -- "$sbom_path" "$workflow")
  if test "$sbom_refs" -lt 2; then
    echo "SBOM $sbom_suffix is generated but never uploaded as an artifact" >&2
    exit 1
  fi
  if ! grep -Fq -- "\"sbom/parley-\$TAG$sbom_suffix\"" "$workflow"; then
    echo "SBOM $sbom_suffix is never attached to the release" >&2
    exit 1
  fi
  # -source sits after -fips: parley-$TAG-fips-source.spdx.json, not
  # parley-$TAG-source-fips.spdx.json. Concatenating the existing suffix
  # onto `-fips` produces that order for every format.
  fips_path="/tmp/parley-\${{ needs.validate.outputs.tag }}-fips${sbom_suffix}"
  fips_refs=$(grep -Fc -- "$fips_path" "$workflow")
  if test "$fips_refs" -lt 2; then
    echo "FIPS SBOM $sbom_suffix is generated but never uploaded as an artifact ($fips_path)" >&2
    exit 1
  fi
done
for fips_attach in \
  '"sbom/parley-$TAG-fips.spdx.json"' \
  '"sbom/parley-$TAG-fips-source.spdx.json"' \
  '"sbom/parley-$TAG-fips.cdx.json"' \
  '"sbom/parley-$TAG-fips-source.cdx.json"'; do
  if ! grep -Fq -- "$fips_attach" "$workflow"; then
    echo "FIPS SBOM $fips_attach is never attached to the release" >&2
    exit 1
  fi
done

# Both formats are actually requested of the action. Matching only the file
# names above would stay green if a step kept its .cdx.json output-file while
# quietly emitting SPDX into it.
test "$(grep -Fc 'format: spdx-json' "$workflow")" -eq 4
test "$(grep -Fc 'format: cyclonedx-json' "$workflow")" -eq 4

# The FIPS variant is a parallel pipeline, not a shortcut past staging
# verification, attestation, or the SBOM. latest-fips is promoted because
# latest is. Job names alone are not enough: publish-fips with
# `needs: [validate]` (build-fips dropped) still greps as present.
build_fips_block=$(job_block build-fips)
test -n "$build_fips_block"
publish_fips_block=$(job_block publish-fips)
test -n "$publish_fips_block"
sbom_fips_block=$(job_block sbom-fips)
test -n "$sbom_fips_block"
attestation_assets_fips_block=$(job_block attestation-assets-fips)
test -n "$attestation_assets_fips_block"

require_needs publish-fips build-fips
require_needs sbom-fips publish-fips
require_needs attestation-assets-fips publish-fips

active_build_fips=$(printf '%s\n' "$build_fips_block" | grep -v '^[[:space:]]*#')
printf '%s\n' "$active_build_fips" | grep -E '^[[:space:]]+target: fips$' >/dev/null \
  || { echo "build-fips is missing a non-comment target: fips" >&2; exit 1; }

printf '%s\n' "$publish_fips_block" | grep -v '^[[:space:]]*#' \
  | grep -F 'uses: actions/attest-build-provenance' >/dev/null \
  || { echo "publish-fips is missing actions/attest-build-provenance" >&2; exit 1; }

printf '%s\n' "$attestation_assets_fips_block" | grep -v '^[[:space:]]*#' \
  | grep -F 'parley-$TAG-fips.sigstore.json' >/dev/null \
  || { echo "attestation-assets-fips does not upload the FIPS Sigstore bundle" >&2; exit 1; }

# The default (non-FIPS) bundle job is a sibling, not a prefix of the FIPS
# one. A check that only greps -fips stays green if this job is deleted.
attestation_assets_block=$(job_block attestation-assets)
test -n "$attestation_assets_block"
require_needs attestation-assets publish
if grep -Eq 'retrospective-bundle|plugins/retrospective|retrospective-.*[.]parley' "$workflow"; then
  echo "release workflow still references retired plugin assets" >&2
  exit 1
fi
require_needs lean-coffee-bundle validate
require_needs publish-receipt lean-coffee-bundle
job_block verify-release-inventory | grep -F 'scripts/tests/coffee-smoke.sh' >/dev/null
for dependency in sbom-assets sbom-assets-fips publish-receipt lean-coffee-bundle; do
  require_needs verify-release-inventory "$dependency"
done
job_block verify-release-inventory | grep -F 'ref: ${{ needs.validate.outputs.release_commit }}' >/dev/null


printf '%s\n' "$attestation_assets_block" | grep -v '^[[:space:]]*#' \
  | grep -F 'parley-$TAG.sigstore.json' >/dev/null \
  || { echo "attestation-assets does not upload the default Sigstore bundle" >&2; exit 1; }

# Holds contents:write to attach the release asset and nothing else — no
# packages:write, no registry credential. Matching only "contents: write"
# would stay green if packages: write were added beside it.
attestation_assets_perms=$(printf '%s\n' "$attestation_assets_block" | awk '
  /^    permissions:/ { in_perm = 1; next }
  in_perm && /^    [a-zA-Z_-]+:/ { exit }
  in_perm { print }
')
test -n "$attestation_assets_perms"
active_attestation_assets_perms=$(printf '%s\n' "$attestation_assets_perms" | grep -v '^[[:space:]]*#')
printf '%s\n' "$active_attestation_assets_perms" | grep -E '^[[:space:]]+contents: write$' >/dev/null \
  || { echo "attestation-assets is missing contents: write" >&2; exit 1; }
if printf '%s\n' "$active_attestation_assets_perms" | grep -E 'packages:' >/dev/null; then
  echo "attestation-assets must not hold registry permission" >&2
  exit 1
fi
perm_keys=$(printf '%s\n' "$active_attestation_assets_perms" | grep -cE '^[[:space:]]+[a-zA-Z0-9_-]+:' || true)
if test "$perm_keys" -ne 1; then
  echo "attestation-assets must hold contents: write only, found $perm_keys permission keys" >&2
  printf '%s\n' "$active_attestation_assets_perms" >&2
  exit 1
fi

# The receipt must name the default bundle. The -fips line is a different
# printf; deleting this one used to leave the script green.
grep -v '^[[:space:]]*#' "$workflow" | grep -F 'parley-%s.sigstore.json' >/dev/null \
  || { echo "publish receipt does not list parley-\$TAG.sigstore.json" >&2; exit 1; }

grep -Fq -- '--tag "$IMAGE:$VERSION-fips"' "$workflow"
grep -Fq -- '--tag "$IMAGE:latest-fips"' "$workflow"
test "$(grep -Fc 'test "$actual" = "$expected"' "$workflow")" -eq 2
grep -Fq 'oci-archive:/release/parley-image-fips.tar "docker://$STAGING_IMAGE:$STAGING_TAG"' "$workflow"
if grep -F 'oci-archive:/release/parley-image-fips.tar "docker://$IMAGE:$VERSION-fips"' "$workflow"; then
  echo "FIPS OCI artifact is copied directly to the final version tag" >&2
  exit 1
fi
test "$(digest_guard 'test "$resolved_fips" = "$FIPS_DIGEST" '"\\")" -eq 1 \
  || { echo "FIPS digest comparison is missing the failing || { ... exit 1; } continuation" >&2; exit 1; }

# Run the validate step itself, not a grep of it: deleting the line that
# sources the pin reader, or deriving version as "$TAG" instead of "${TAG#v}",
# keeps every substring above and refuses every future release.
validate_script=$(awk '
  /^      - name: Validate published release$/ { in_step = 1; next }
  in_step && /^        run: \|$/ { in_run = 1; next }
  in_run && /^          / { sub(/^          /, ""); print; next }
  in_run { exit }
' "$workflow")
test -n "$validate_script"

vwork=$(mktemp -d)
trap 'rm -rf "$vwork"' EXIT
git init -q --bare -b main "$vwork/origin.git"
git clone -q "$vwork/origin.git" "$vwork/clone" 2>/dev/null
git -C "$vwork/clone" config user.name "Test Contributor"
git -C "$vwork/clone" config user.email "contributor@example.com"
mkdir -p "$vwork/clone/scripts/lib" "$vwork/clone/site/src"
cp "$repo_root/scripts/lib/release-pins.sh" "$vwork/clone/scripts/lib/"
echo 'export const VERSION = "1.2.3";' >"$vwork/clone/site/src/version.mjs"
git -C "$vwork/clone" add -A
git -C "$vwork/clone" commit -q -m fixture
git -C "$vwork/clone" push -q origin HEAD:main
git -C "$vwork/clone" tag v1.2.3
git -C "$vwork/clone" tag v1.2.4

run_validate() {
  : >"$vwork/output"
  (cd "$vwork/clone" && TAG=$1 PRERELEASE=false GITHUB_OUTPUT="$vwork/output" \
    bash -c "$validate_script") >"$vwork/validate.log" 2>&1
}

if ! run_validate v1.2.3; then
  echo "validate refused a tag whose version.mjs matches it" >&2
  cat "$vwork/validate.log" >&2
  exit 1
fi
grep -Fqx 'version=1.2.3' "$vwork/output" \
  || { echo "validate did not output version=1.2.3" >&2; exit 1; }
if run_validate v1.2.4; then
  echo "validate accepted v1.2.4 on a commit whose version.mjs reads 1.2.3" >&2
  exit 1
fi
grep -Fq 'cut before the pin bump' "$vwork/validate.log" \
  || { echo "validate refused v1.2.4 without naming the cause" >&2; cat "$vwork/validate.log" >&2; exit 1; }

# Run both publish steps against a recording docker. Staging tags belong to the
# private package, and nothing reaches the public one until the staged digest
# and the tag's commit are checked. No final tag exists until an anonymous copy
# proves the public package holds every platform.
mkdir "$vwork/publish-bin"
cat > "$vwork/publish-bin/docker" <<'EOF'
#!/usr/bin/env bash
set -eu
args=" $* "
if [[ "$args" == *" inspect "* ]]; then
  if test "$CASE" = bad-digest; then echo sha256:bad; else echo sha256:good; fi
  exit
fi
case "$args" in
  *" list-tags --authfile "*) echo "staging readable" ;;
  *" list-tags "*) echo "staging anonymous"; test "$CASE" = public-staging ;;
  *" copy "*" dir:/tmp/public "*)
    case "$args" in *authfile*|*auth.json*) echo "read back with credentials" ;; *) echo "read back ${*: -2:1}" ;; esac
    test "$CASE" != incomplete ;;
  *" copy "*) echo "copy ${*: -2:1} ${*: -1}" ;;
  *" buildx imagetools create "*) echo "tag ${*:4}" ;;
  *) echo "unexpected docker $*"; exit 1 ;;
esac >> "$DOCKER_LOG"
EOF
chmod +x "$vwork/publish-bin/docker"
cp "$repo_root/scripts/check-staging-package.sh" "$vwork/clone/scripts/"
mkdir "$vwork/clone/release"
echo sha256:good > "$vwork/clone/release/image-digest.txt"
git -C "$vwork/clone" push -q origin v1.2.3
good_commit=$(git -C "$vwork/clone" rev-parse 'v1.2.3^{commit}')

for variant in '' -fips; do
  job="publish$variant"
  job_block "$job" | grep -Fx '          STAGING_IMAGE: ${{ needs.validate.outputs.image }}-staging' >/dev/null \
    || { echo "$job does not stage to the separate package" >&2; exit 1; }
  publish_script=$(job_block "$job" | awk '
    /^        id: publish$/ { in_step = 1; next }
    in_step && /^        run: \|$/ { in_run = 1; next }
    in_run && /^          / { sub(/^          /, ""); print; next }
    in_run { exit }
  ')
  test -n "$publish_script"
  run_publish() {
    : >"$vwork/docker.log"
    (cd "$vwork/clone" && PATH="$vwork/publish-bin:$PATH" DOCKER_LOG="$vwork/docker.log" \
      CASE=$1 VALIDATED_COMMIT=$2 TAG=v1.2.3 VERSION=1.2.3 MAJOR_MINOR=1.2 IMAGE=pub \
      STAGING_IMAGE=pub-staging STAGING_TAG=run SKOPEO_IMAGE=skopeo \
      GITHUB_OUTPUT="$vwork/output" bash -c "$publish_script") >"$vwork/publish.log" 2>&1
  }

  run_publish ok "$good_commit" || { cat "$vwork/publish.log" >&2; exit 1; }
  diff - "$vwork/docker.log" <<EOF
staging readable
staging anonymous
copy oci-archive:/release/parley-image$variant.tar docker://pub-staging:run
copy docker://pub-staging@sha256:good docker://pub@sha256:good
read back docker://pub@sha256:good
tag --tag pub:1.2.3$variant --tag pub:1.2$variant --tag pub:latest$variant pub@sha256:good
EOF

  for refused in public-staging bad-digest moved-tag incomplete; do
    commit=$good_commit
    test "$refused" != moved-tag || commit=moved
    if run_publish "$refused" "$commit"; then
      echo "$job published despite $refused" >&2
      exit 1
    fi
    case "$refused" in
      public-staging) unwanted='^(copy|tag) ' ;;
      incomplete) unwanted='^tag ' ;;
      *) unwanted='docker://pub@|^tag ' ;;
    esac
    if grep -E "$unwanted" "$vwork/docker.log" >&2; then
      echo "$job went too far after $refused" >&2
      exit 1
    fi
  done
done

mkdir "$vwork/bin"
cat > "$vwork/bin/docker" <<'EOF'
#!/usr/bin/env bash
set -eu
test "${*:6:4}" = 'inspect --authfile /auth.json --raw'
test "${@: -1}" = "docker://$IMAGE@$DIGEST"
printf '%s\n' "$SBOM_INDEX"
exit "$SBOM_INSPECT_STATUS"
EOF
chmod +x "$vwork/bin/docker"

platform_digest=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
index_digest=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
platform_manifest='{"platform":{"os":"linux","architecture":"amd64"},"digest":"'"$platform_digest"'"}'
other_manifest='{"platform":{"os":"linux","architecture":"arm64"},"digest":"'"$index_digest"'"}'
attestation='{"platform":{"os":"unknown","architecture":"unknown"},"digest":"'"$index_digest"'"}'

run_platform() {
  : > "$vwork/platform-output"
  PATH="$vwork/bin:$PATH" IMAGE=ghcr.io/example/parley DIGEST="$index_digest" \
    SKOPEO_IMAGE=fixture GITHUB_OUTPUT="$vwork/platform-output" \
    SBOM_INDEX="$1" SBOM_INSPECT_STATUS="$2" \
    bash "$repo_root/scripts/resolve-sbom-platform.sh"
}

run_platform "{\"manifests\":[$other_manifest,$platform_manifest,$attestation]}" 0
test "$(cat "$vwork/platform-output")" = "digest=$platform_digest"

bad_manifest='{"platform":{"os":"linux","architecture":"amd64"},"digest":"not-a-digest"}'
empty_digest='{"platform":{"os":"linux","architecture":"amd64"},"digest":""}'
multiline_digest='{"platform":{"os":"linux","architecture":"amd64"},"digest":"\n'"$platform_digest"'"}'
for manifests in "$other_manifest,$attestation" "$platform_manifest,$platform_manifest" \
  "$platform_manifest,$empty_digest" "$bad_manifest" "$multiline_digest"; do
  if run_platform "{\"manifests\":[$manifests]}" 0; then
    echo "SBOM resolver accepted an invalid platform index: $manifests" >&2
    exit 1
  fi
  test ! -s "$vwork/platform-output"
done
if run_platform "{\"manifests\":[$platform_manifest]}" 1; then
  echo "SBOM resolver accepted a failed inspect" >&2
  exit 1
fi
test ! -s "$vwork/platform-output"
if run_platform "{\"manifests\":{\"linux-amd64\":$platform_manifest}}" 0; then
  echo "SBOM resolver accepted an object in place of the manifest array" >&2
  exit 1
fi
test ! -s "$vwork/platform-output"

for job in sbom sbom-fips; do
  job_block "$job" | grep -Fx '        run: bash scripts/resolve-sbom-platform.sh' >/dev/null
done

echo "release workflow checks passed"
