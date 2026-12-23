#!/usr/bin/env bash
# Refuse to stage a release unless the staging package exists and is private.
# A package first pushed by a workflow takes the repository's visibility, which
# is public here, and GitHub cannot make a public package private again.
set -euo pipefail

if ! docker run --rm --volume "$HOME/.docker/config.json:/auth.json:ro" \
  "$SKOPEO_IMAGE" list-tags --authfile /auth.json "docker://$STAGING_IMAGE" >/dev/null; then
  echo "::error::cannot read $STAGING_IMAGE. Create it as a private package and give this repository Write access (docs/agents/ship.md#staging-package), then re-run the failed jobs. This job has published nothing."
  exit 1
fi
if docker run --rm "$SKOPEO_IMAGE" list-tags "docker://$STAGING_IMAGE" >/dev/null 2>&1; then
  echo "::error::$STAGING_IMAGE is public; it must be private (docs/agents/ship.md#staging-package). This job has published nothing."
  exit 1
fi
