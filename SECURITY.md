# Security

## Reporting a vulnerability

Do not open a public Issue or Discussion. Use [GitHub private vulnerability
reporting](https://github.com/lets-parley/parley/security/advisories/new)
(enabled on this repository) or email
[security@letsparley.io](mailto:security@letsparley.io).

Include the affected version, deployment context, impact, reproduction steps,
and any suggested mitigation. A proof of concept helps but is not required. Do
not include secrets or data from an instance you do not own or have permission
to test.

The project aims to acknowledge a report within **five business days**, complete
initial triage within **ten business days**, and coordinate disclosure within
**90 calendar days**. These are response targets for a small, volunteer-run
project, not an on-call support contract. We will share material changes to the
assessment or timeline with the reporter.

If a fix ships, you will be credited in the release notes unless you would rather
not be.

## Supported versions

Only the latest patch release in the current minor series is supported. Older
patch and minor releases do not receive backported security fixes.

| Version | Supported |
|---|---|
| 0.38.0 | Yes |
| 0.37.0, 0.36.1, 0.36.0, 0.35.0, 0.34.0, 0.33.1, 0.33.0, 0.32.0, 0.31.0, 0.30.0, 0.29.0, 0.28.0, 0.27.0, 0.26.0, 0.25.0, 0.24.0, 0.23.0, 0.22.0, 0.21.2, 0.21.1, 0.21.0, 0.20.0, 0.19.0, 0.18.1, 0.18.0, 0.17.0, 0.16.2, 0.16.1, 0.16.0, 0.15.0, 0.14.0, 0.13.0, 0.12.0, 0.11.1, 0.11.0, 0.10.0, 0.9.1, 0.9.0, 0.8.0, 0.7.3, 0.7.2, 0.7.1, 0.7.0, 0.6.1, 0.6.0, 0.5.0, 0.4.4, 0.4.3, 0.4.2, 0.4.1, 0.4.0, 0.3.0, 0.2.3, 0.2.2 | No — superseded |
| 0.2.0, 0.2.1 | **No — have a known vulnerability, see below** |
| 0.1.0 | **No — has known vulnerabilities, see below** |

## Known vulnerable versions

**v0.1.0, v0.2.0, v0.2.1 — a disconnect during a broadcast could kill the
server.** Every release before v0.2.2 could be crashed remotely by an ordinary
client disconnecting at the wrong moment. Closing a browser tab while the room
was broadcasting could send a frame on an already-closed channel, and the
resulting panic ran in a timer goroutine with nothing above it to recover —
so the process exited, taking down every room on the instance, not just the
one the client was in. No authentication was required beyond whatever it takes
to join a space, and no unusual client behavior: a normal tab close at an
unlucky moment was enough.

Fixed in v0.2.2. Denial of service only — no data disclosure, no write access,
and unrevealed votes were never exposed by it. Upgrade to v0.2.2; there is no
configuration-level mitigation, though an instance behind a proxy that restarts
it automatically will recover on its own.

**v0.1.0 — room-code throttle bypass.** When Parley was reachable directly
rather than through a trusted proxy, the per-address limit on wrong room-code
guesses could be evaded, making a six-character code brute-forceable. Fixed in
v0.2.0 by making proxy-header trust opt-in via `TRUST_PROXY_HEADERS`.

No vulnerable tag or container image is ever **moved** onto fixed code.
Retagging would silently change what a version means for anyone who had already
pulled it, and would break digest verification. A clearly-labeled bad version
is safer than a mutated one, so v0.1.0, v0.2.0 and v0.2.1 all still point at the
code they shipped with.

v0.2.2 is the floor for both; upgrade to the current release, v0.38.0.

To confirm an upgrade actually took effect, ask the running instance which build
it is on: `curl -s https://your-parley/version` answers `{"version":"0.38.0"}`.
The endpoint is unauthenticated and does not touch the database on purpose, so
it answers even when the instance is otherwise unhealthy. Details:
<https://www.letsparley.io/operations/runbook/#which-version-is-this-instance-running>.

## Security model, in one paragraph

Parley's access boundary is a shared passcode per space. Members can read and
share that code; only an owner can rotate, remove, or add it. Inside a session, the facilitator alone creates, edits,
reorders, selects, and deletes stories and controls the meeting, while ordinary
members may vote or write their own standup entry. Passcodes are stored
readable on purpose, so a database dump discloses them. Vote secrecy before a
reveal is enforced in the serializer, so unrevealed votes are absent from API
responses, WebSocket frames and CSV exports alike. Active WebSockets revalidate
their shared-store session at least every 30 seconds and close with policy code
1008 when a token is revoked or expires; logout disconnects the token's sockets
synchronously.

Plugins run as WebAssembly in-process with no
sockets, no filesystem and no SQL. Every effect goes through a host function
that checks a capability grant against the install record immediately before
acting, outbound HTTP is https-only against an operator-approved allowlist with
every resolved address screened and every redirect hop rechecked, and an
upgrade asking for wider capabilities waits for an operator while the old
grants stay in force. The mechanism behind each of those claims is documented
at <https://www.letsparley.io/security/plugin-sandbox/>. With no plugin installed
nothing is compiled or run.

Plugin bundles are signed with Ed25519 and run only if their signer is in the
operator's `PLUGIN_TRUSTED_KEYS`; unsigned bundles are refused unless the
operator sets `PLUGIN_ALLOW_UNSIGNED=true`. Trusting a key is the operator's
decision, so confirm a key id through a channel other than the one that
delivered the key or the bundle. The key that signs the plugins the project
releases:

- key id: `0cd66eaa7f49d7b6`
- public key (for `PLUGIN_TRUSTED_KEYS`): `oim8Oxx2DAbMZeEceLTowuabh+KnJ+mEsde1ijmiH4E=`

The key id is the first 8 bytes of the SHA-256 of the raw public key, so
`parley plugin verify -key <public key> FILE` printing this key id confirms both.

`AUTH_MODE=open` is suitable only for a trusted network. A public deployment
needs a space passcode or external SSO/authentication proxy plus ingress abuse
controls. OIDC identifies people but does not replace space membership.

The full model, threat model, and every known gap are documented at
<https://www.letsparley.io/security/>. The gaps are listed at
<https://www.letsparley.io/known-limitations/> — please read that before
reporting a missing feature as a vulnerability.

## Security program and assurance

The [security program](https://www.letsparley.io/security/program/) separates
maintainer and deployment-operator responsibilities and defines CSF 2.0,
SSDF 1.1, ASVS 5.0.0 Level 2, and SLSA 1.2 engineering baselines and targets.
The [evidence register](docs/security/README.md) records current references,
gaps, and verification work. These targets are not claims of a completed
assessment, a SLSA level, or certification. Enterprise assurance is scoped to
the actual organization or operated service; it cannot attest to customer-run
infrastructure. See [integration data flows and requirements](https://www.letsparley.io/security/integrations/)
for enabled outbound paths and future connector work.

## What is not a vulnerability

These are documented, deliberate, and not bugs:

- **Passcodes are readable in the database.** By design; a code is meant to be
  read off the space page and passed on.
- **Any member can read and share a space's passcode.** Only an owner can
  rotate it, remove it, or add one to an open space, and each change is
  written to the org audit log. An org admin has custody of every space in
  their org (management without access — see
  <https://www.letsparley.io/security/organizations/>).
- **Story-queue control is facilitator-only.** Ordinary members retain voting
  and their own standup entries.
- **Anonymous participation.** That is the default product.
- **No general-purpose ingress rate limiter.** Parley limits room-code guesses,
  open-mode identity creation, and resource counts. Apply connection and request
  abuse controls at the ingress too.
- **No HSTS or Permissions-Policy header.** Parley does not terminate TLS; set
  these at your reverse proxy.
- **No HSTS header on the documentation site.** `www.letsparley.io` is hosted on
  GitHub Pages, which does not let a site set response headers. Plain HTTP
  redirects to HTTPS there, but no `Strict-Transport-Security` header is sent.
  This is an accepted limit of the docs host. It does not affect a Parley
  instance, where your own reverse proxy sets the header.
- **A session cookie is not bound to an address or device.**

Reports about a Parley instance someone else operates should go to that
operator, not here.
