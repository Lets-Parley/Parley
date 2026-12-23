# plugins/

Examples that extend Parley without a core commit. A pull request that
touches this tree may not also change `internal/`, `cmd/`, `web/src/`,
`web/embed.go`, `go.mod` or `go.sum` — `scripts/check-core-untouched.sh` is
the CI leg.

| Directory | Example |
| --- | --- |
| `hello/` | One kind, a tiny UI, no capabilities |
| `settings-demo/` | An admin settings schema with a secret, read by the guest |
| [lean-coffee/](lean-coffee/) | Reference ceremony with private ballots, a timed agenda, decisions, actions and a recap |
