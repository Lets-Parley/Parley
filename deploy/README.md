# Provider Compose base

Build provider imports from the same `docker-compose.yml` that
`scripts/bump-release-pins.sh` updates. This base is for a private, single-host
network with the bundled Postgres 16. It has no gateway or published ports.
For a database on another host, follow the
[deployment contract](https://www.letsparley.io/operations/deployment/#portable-deployment-contract)
for direct, verified TLS instead.

Use the source revision for the selected release and the standard image index
digest from its verified inventory. The renderer checks the source tag and
digest format. It cannot authenticate a digest you supply. With Python 3
and PyYAML installed, run from the repository root:

```sh
scripts/check-release-pins.sh
scripts/render-release-manifests.sh "$TAG" "$DIGEST" "$OUTPUT_DIR" --provider-base
```

Use `parley-$TAG-provider-base.yml` alongside your provider's routing and
secret settings. The regular Compose and Kubernetes files keep their usual
names and contents. The optional base is a local input to a provider import.

- Set `BASE_URL` to the exact public HTTPS origin. Route through protected
  ingress only. The base requires a value but cannot check the public route.
- On first install, generate one URL-safe `POSTGRES_PASSWORD` per project
  (for example, `openssl rand -hex 24`) and save it in the provider secret
  store. Both services consume the same value. Never commit expanded Compose
  output or print it in logs.
- Keep the project identity, `parley-data` volume and original secret during
  an app upgrade. After checking a backup, replace the app image with the
  selected digest. Confirm the effective version, readiness and read-back
  of existing data. Schedule database major upgrades separately.

Run `python3 scripts/tests/provider-base-test.py` with Docker Compose v2 to
check resolved settings across two fixture releases without starting services.

## Rehearse a protected deployment

Use the release's standard image digest from independently verified inventory.
Match the release tag in `docker-compose.yml`. From a checkout with the
[evaluation gateway](https://www.letsparley.io/operations/reverse-proxy/),
use Node 26, OpenSSL, Docker Compose v2.24.4 or later and a free loopback
port 18443. Run these commands from the repository root.

```sh
(cd web && npm ci --ignore-scripts && npx playwright install chromium-headless-shell)
PARLEY_ACCEPTANCE_DIGEST="$DIGEST" node scripts/tests/evaluation-gateway.mjs --acceptance
```

This opt-in run creates an isolated Compose project, self-signed localhost
certificate and random passwords. It verifies the running image against
the supplied digest, effective origin, gateway denial, open-mode sign-in
and the reported version. Two isolated Chromium contexts vote and reveal,
then reconnect after the app and gateway are replaced. The check compares
the identities, unique story and votes before and after replacement,
including fresh page loads. It removes the project and volumes on success
or failure. Keep the result JSON only after exit status zero. On cleanup
failure use the reported project name to find leftover test resources and
remove only those resources. Never share resolved Compose output.

### Run against another disposable installation

Only an authorized operator should run an external adapter. Use a separate
project with a spending limit and no production recipients. Keep provider
credentials in the operator's environment and keep hosted runs out of pull
requests. The adapter targets the protected evaluation profile with a Basic
gateway user named `team`, trusted HTTPS, a private app and a private
database. It does not verify OIDC, backup restoration or provider billing.

An operator script at the repository root can call the same check. Supply
the following callbacks using your deployment tools. The example assumes
a local module implementing them.

```js
import { acceptDeployment } from './scripts/tests/deployment-acceptance.mjs'
import { install, inspect, replace, cleanup } from './disposable-provider.mjs'

const result = await acceptDeployment({
  version: process.env.RELEASE_VERSION, digest: process.env.DIGEST,
  install, inspect, replace, cleanup,
})
console.log(JSON.stringify(result))
```

Each callback receives the same unique run name. Limit all operations to
the resources it creates. Bound provider operations, silence raw command
output and set a provider-side expiration in case the runner is interrupted.

- `install(name)` creates fresh storage and the selected release. Wait for
  readiness and return `{ origin, password }` with the HTTPS browser origin
  (no path or trailing slash) and a unique gateway password.
- `inspect(name)` reads back `{ instance, digest, origin }` from the running
  deployment. Supply the unique app instance identifier, resolved release
  digest and effective app origin. Never echo requested settings as evidence.
- `replace(name)` replaces the app at the same digest, drains existing
  sockets, refreshes gateway routing and waits for readiness. Preserve
  credentials, the database, storage and the browser origin.
- `cleanup(name)` removes all test resources even after partial installation.
  Confirm removal and throw on failure. The check reports cleanup failures
  separately from the failing stage. Reconcile billable resources afterward.
