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
