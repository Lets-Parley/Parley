# Release notes

With the version-pin pull request, add `docs/releases/vX.Y.Z.md`. Ask the
release reviewer to check it against the tagged changes, the release
inventory, and the upgrade test. Describe observable impact and name the
previous version tested. Record anything still unverified explicitly.

Use these headings.

- **Highlights** — what changes for people using Parley.
- **Upgrade notes** — migrations, changed settings, and operator steps.
- **Compatibility** — breaking changes, supported prerequisites, and plugin
  or client impact when relevant.
- **Security** — fixed public advisories or a statement of what was reviewed.
- **Backup and rollback** — verification of the backup, and when a restore
  is required.
- **Known issues** — limitations and workarounds.
- **Verification** — tests, outcomes, and remaining checks.

The release cutter validates these sections on the exact `origin/main`
commit it will tag. It prepends that Markdown to GitHub's generated change
list. After the first rollout on a clean machine, record upgrade and
restore results with the release and link them from
[#842](https://github.com/Lets-Parley/Parley/issues/842).
