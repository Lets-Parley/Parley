# Parley

**Planning poker, daily standups, retrospectives and kudos for your team, at your table.**
Self-hosted and open source: one Go binary and
Postgres. No account needed in open mode; sign in through OIDC when you want one.

[![ci](https://github.com/lets-parley/parley/actions/workflows/ci.yml/badge.svg)](https://github.com/lets-parley/parley/actions/workflows/ci.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![go](https://img.shields.io/badge/go-1.26-00ADD8?logo=go&logoColor=white)](go.mod)
[![container](https://img.shields.io/badge/ghcr.io-parley-2496ED?logo=docker&logoColor=white)](https://github.com/lets-parley/parley/pkgs/container/parley)

**[www.letsparley.io](https://www.letsparley.io)** — the documentation:
[quickstart](https://www.letsparley.io/quickstart/),
[features](https://www.letsparley.io/features/),
[operations](https://www.letsparley.io/operations/),
[security](https://www.letsparley.io/security/), and a frank list of
[known limitations](https://www.letsparley.io/known-limitations/).

**[Play a demo round](https://www.letsparley.io/demo/)** in your browser, with four
simulated teammates. No signup, and nothing to install.

![A revealed planning poker round in Parley](docs/screenshot-poker.png)

## Contents

- [Why](#why)
- [Features](#features)
- [More screenshots](#more-screenshots)
- [Quickstart](#quickstart)
- [Configuration](#configuration)
- [Reverse proxy (HTTPS + WebSockets)](#reverse-proxy-https--websockets)
- [Kubernetes](#kubernetes)
- [Sign-in](#sign-in)
- [Security model](#security-model)
- [Backups](#backups)
- [Upgrading](#upgrading)
- [Troubleshooting](#troubleshooting)
- [Development](#development)
- [Roadmap](#roadmap)
- [Contributing](#contributing)
- [License](#license)

## Why

Parley planning poker starts from an invite link. By default, someone opens it,
types a name and takes a seat, with no account, seat count, or credit card. The
tickets, votes, and standup notes are stored in a Postgres database you run.

One Go binary and a Postgres database. The frontend is compiled into the binary,
so there is no second service, no Node runtime in production, and nothing to
keep in sync. Point a container at a database and you have a table your team can
sit at.

## Features

### Planning poker

- **Story queue.** The facilitator adds work as a ticket (with a reference like
  `PLAT-412`) or as an ad-hoc line item, with optional notes, and controls its
  order and selection. Ordinary members retain their own votes.
- **Four decks built in:** Fibonacci, modified Fibonacci, T-shirt sizes, and
  powers of two. Every deck carries `?` and a coffee card.
- **Decks of your own.** A space owner saves its own card sets under
  **Settings → Decks**, and they sit beside the built-in four when a session is
  created. A saved deck is a template — a session copies the cards, so editing
  or deleting a deck never changes a room that is already dealing them.
- **Hidden votes.** Nobody sees a value until the facilitator hits **Reveal**.
  Votes stay on the server until the round is revealed, not just hidden in the browser.
  Teams that prefer the last vote to open the round turn on **auto-reveal**.
- **Open voting** for a team that is not all in the room at once: the round
  waits for everyone who has been in *this* room rather than only whoever is
  connected, so somebody can vote hours later and still complete it. It never
  reveals a round by itself — that stays auto-reveal's question.
- **Stats that suit the deck.** Median up front, per-value counts underneath,
  average only when the deck is numeric. A T-shirt round reports mode and range
  instead of inventing a meaningless "M-and-a-half".
- **Save the estimate:** one click writes the agreed number onto the story and
  moves the queue along.
- **Spectators** can step back from the table and watch without holding up the
  round. They don't count toward the auto-reveal, and stepping out mid-round
  ends the wait there and then if everyone else has already voted.

### Daily standup

- **Round-robin order** with a timer for each person, so the quiet people get
  their turn and the talkative ones can see the clock. The room shows whose turn
  it is and how long is left. A turn is 90 seconds unless you pick another
  length, from 30 seconds to 10 minutes, when you create the room.
- **Skip / absent** without losing anyone's place in the rotation.
- **Yesterday writes itself.** Whatever you put in "today" last standup is
  waiting in "yesterday" at the next one.
- **Write ahead.** Fill your entry in before the meeting; it saves itself as you
  type, and an incoming update from someone else can't eat your keystrokes.
- **Commitments that carry.** Add a line for what you will actually do; it waits
  above your fields at the next standup and asks one question — did that land?
  Yes closes it, No carries it on. Two No's and the commitment is flagged as
  stuck, which is a fact about the work and not a mark against a name.
- **Blockers roundup** at the end, ready to copy into a channel.

### Retrospectives

Write notes with authors hidden until reveal, group them, vote and agree on
actions. Follow up on open items in the next retro in the same space. Available
in every organization and in open mode without installing a plugin.

Existing plugin rooms remain separate. See the
[upgrade and optional test cleanup guide](https://www.letsparley.io/features/retrospective/#upgrading).

### Spaces

- **One memorable link per team.** `/o/acme/s/platform-team`, and that's the URL
  you paste in chat. A space lives inside an organization, so its address always
  names both.
- **Protected by default.** New spaces get an 8-character join code. People
  enter the code, pick a name, and they're in. The space page shows the code
  and a one-click invite; an owner can mint a new code from
  `/o/<org>/s/<slug>/settings`, or open the space so the link alone is the invite.
- **Roster with presence:** who's around, who's in a session, and a jump
  straight to the table they're sitting at.
- **Customizable avatars.** Pick one of thirty voxel-art portraits, and it
  follows you through the roster, the table, and every standup.
- **Session history**, searchable by title and filterable by kind.

### Guest links

- **One link, one room, one day.** A facilitator mints a guest link and hands it
  to a contractor or somebody from another team. They type a name and sit down
  at that table — no account, no space membership, and no sight of anything
  else the instance holds. The roster marks them a guest whatever name they
  chose. It expires in 24 hours and can be redeemed 25 times.
- **The URL is the credential**, so share it the way you would share a
  password. The token rides in the URL fragment, which never reaches the server
  or a `Referer` header, and Parley wipes it from the address bar on arrival.
- **Revoke means gone.** Revoking a link closes the sockets of everyone who
  already redeemed it, on the spot. Their votes stay in the meeting they took
  part in. Guests vote fully in a poker room, and in a standup take a place in
  the round and get the turn when it comes round to them; starting, advancing
  and skipping the round stay with the facilitator. In a retro, guests can
  contribute to the current board. Follow-ups stay with space members.

### Everything else

- **No accounts, or your accounts.** A name and a cookie by default; point
  `AUTH_MODE=oidc` at any OpenID Connect provider and people sign in with the
  identity they already have.
- **Live for everyone.** WebSocket-backed, with shared-store session
  revalidation at least every 30 seconds and a reconnect banner that tells the
  truth about the connection instead of silently going stale.
- **CSV export** for any session: estimates, votes per person, standup entries
  and retro reports.
  Cells that start with `=` are escaped, so an export can't run formulas in a
  spreadsheet.
- **Handing the room over.** The facilitator can pass the role to anyone on the
  roster in one press, in poker and standup alike. If they drop off instead,
  anyone at the table can claim it after a 60-second grace period. Either way
  the room is told who is driving now.
- **Light, dark, and system themes.**
- **Boring to operate.** `/healthz` that never touches the database, `/readyz`
  that checks both Postgres and this replica's cross-replica listener, structured JSON logs, migrations applied at boot, and a refusal to
  start rather than run against a database a newer version has already migrated.

## More screenshots

| | |
|---|---|
| ![Standup in progress](docs/screenshot-standup.png) | ![The space page](docs/screenshot-space.png) |
| A standup mid-rotation, timer running | Sessions, roster, and the join code |

![The same round in dark mode](docs/screenshot-poker-dark.png)

## Quickstart

### The short way

With Docker Engine, the Compose plugin (`docker compose`), `curl` and `openssl`
installed, this starts Parley and Postgres in a new `parley` folder:

```sh
(
  umask 077
  if [ "${POSTGRES_PASSWORD+x}${BASE_URL+x}${PARLEY_HOST_PORT+x}${COMPOSE_PROJECT_NAME+x}${COMPOSE_FILE+x}${COMPOSE_ENV_FILES+x}${COMPOSE_DISABLE_ENV_FILE+x}" ]; then
    echo 'Use a clean shell. Unset POSTGRES_PASSWORD, BASE_URL, PARLEY_HOST_PORT, COMPOSE_PROJECT_NAME, COMPOSE_FILE, COMPOSE_ENV_FILES and COMPOSE_DISABLE_ENV_FILE.' >&2
    exit 1
  fi
  volumes=$(docker volume ls -q) || exit 1
  if echo "$volumes" | grep -qx parley_parley-data; then
    echo 'Parley already has a database here: parley_parley-data' >&2
    exit 1
  fi
  mkdir parley && cd ./parley &&
  curl -fsSLo docker-compose.yml https://github.com/Lets-Parley/Parley/releases/download/v0.38.0/parley-v0.38.0-compose.yml &&
  password=$(openssl rand -hex 24) &&
  echo "POSTGRES_PASSWORD=$password" > .env &&
  docker compose up -d --wait --wait-timeout 120
)
```

Open http://localhost:8080 and name a space. Run later `docker compose` commands
from the `parley` folder.

Both installers expect a clean shell and a new default project. If a volume
already exists, find the original installation and its `.env`. Do not reset the
volume or generate another password. If startup fails, keep the folder and
`.env`, check `docker compose ps` and `docker compose logs --tail 50 app db`
locally, then retry `docker compose up -d --wait`. If setup failed before
creating credentials, inspect and move the incomplete folder before retrying.

`.env` holds only the generated database password, and Parley needs nothing else
to start. To change a setting, see
[App settings in Compose](https://www.letsparley.io/operations/deployment/#app-settings-in-compose).

These commands trust the download. To check the release manifest and the app
image against the published release first, use the next section instead of this
one, not after it.

### On your own machine

Install Docker Engine with the Compose plugin (`docker compose`), plus
`curl`, `jq`, `shasum` and `openssl`. Run this from a directory where you can
create a new `parley` folder. It downloads the manifest and sample from one
release, verifies the manifest and the pinned app image against the
published release metadata, then waits for readiness.

```sh
(
  set -eu
  umask 077
  tag=v0.38.0
  repo=Lets-Parley/Parley
  asset="parley-$tag-compose.yml"
  image=ghcr.io/lets-parley/parley
  if [ "${POSTGRES_PASSWORD+x}${BASE_URL+x}${PARLEY_HOST_PORT+x}${COMPOSE_PROJECT_NAME+x}${COMPOSE_FILE+x}${COMPOSE_ENV_FILES+x}${COMPOSE_DISABLE_ENV_FILE+x}" ]; then
    echo 'Use a clean shell. Unset POSTGRES_PASSWORD, BASE_URL, PARLEY_HOST_PORT, COMPOSE_PROJECT_NAME, COMPOSE_FILE, COMPOSE_ENV_FILES and COMPOSE_DISABLE_ENV_FILE.' >&2
    exit 1
  fi
  if [ "${PARLEY_PREPARE_ONLY:-0}" != 1 ]; then
    volumes=$(docker volume ls -q) || exit 1
    if echo "$volumes" | grep -qx parley_parley-data; then
      echo 'Parley already has a database here: parley_parley-data' >&2
      exit 1
    fi
  fi
  mkdir parley
  cd ./parley
  trap 'rm -f release.json docker-compose.yml .env.example .env; cd ..; rmdir parley' EXIT

  curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 "https://api.github.com/repos/$repo/releases/tags/$tag" -o release.json
  checksum=$(jq -er --arg name "$asset" '
    .assets[] | select(.name == $name) | .digest | strings |
    select(test("^sha256:[a-f0-9]{64}$"))
  ' release.json) || { printf 'Missing verified asset %s\n' "$asset" >&2; exit 1; }
  digest=$(jq -er --arg tag_image "$image:${tag#v}" '
    .body | split("\n")[] |
    select(startswith("- image `" + $tag_image + "` @ `")) |
    split("`")[3] | select(test("^sha256:[a-f0-9]{64}$"))
  ' release.json) || { printf 'Missing published image digest for %s\n' "$tag" >&2; exit 1; }
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 "https://github.com/$repo/releases/download/$tag/$asset" -o docker-compose.yml
  printf '%s  %s\n' "${checksum#sha256:}" docker-compose.yml | shasum -a 256 -c -
  curl -fsSL --retry 3 --connect-timeout 10 --max-time 60 "https://raw.githubusercontent.com/$repo/$tag/.env.example" -o .env.example
  password=$(openssl rand -hex 24)
  sed "s/^POSTGRES_PASSWORD=$/POSTGRES_PASSWORD=$password/" .env.example > .env

  actual=$(docker compose config --format json | jq -er .services.app.image)
  if [ "$actual" != "$image@$digest" ]; then
    printf 'Expected image %s@%s; got %s\n' "$image" "$digest" "$actual" >&2
    exit 1
  fi
  trap - EXIT
  if [ "${PARLEY_PREPARE_ONLY:-0}" = 1 ]; then
    printf 'Verified %s in %s\n' "$actual" "$PWD"
    exit 0
  fi
  docker compose up -d --wait --wait-timeout 120
  curl -fsS http://localhost:8080/readyz
)
```

For source development, install Git and follow the
[contributor setup](CONTRIBUTING.md). For a deployed instance, follow the
[upgrade and restore guide](https://www.letsparley.io/operations/upgrading/).

Open http://localhost:8080 — you should see the Parley landing page. Name a
space, share nothing yet: it's bound to localhost.

### On a server, shared with your team

Keep the loopback binding. Follow [One server](https://www.letsparley.io/operations/single-server/)
to put HTTPS in front, set `BASE_URL` to the exact browser origin, choose
access controls and verify a live round before sharing. Open mode is for
trusted networks. A space join code only controls entry to that space.

### Against a Postgres you already run

**Template for your own Postgres.** Set the existing Docker network, the
reachable database hostname, database credentials and the CA path on your
host. The hostname must match the database certificate. For a fresh local
Docker test, use the [two-container example](https://www.letsparley.io/quickstart/#try-docker-run-locally).

```sh
docker run -d --name parley --network database-net -p 127.0.0.1:8080:8080 \
  --mount type=bind,src=/absolute/path/to/postgres-ca.pem,dst=/etc/ssl/certs/parley-db-ca.pem,readonly \
  -e DATABASE_URL='postgres://parley:secret@db.example.com:5432/parley?sslmode=verify-full&sslrootcert=/etc/ssl/certs/parley-db-ca.pem' \
  -e BASE_URL='http://localhost:8080' \
  ghcr.io/lets-parley/parley:0.38.0
```

Pin a version rather than `latest` — 0.38.0 is the current release. 0.2.2 is the
security floor: every earlier release can be crashed remotely by a disconnecting
client.

## Configuration

The table describes the application process. For Compose, use the
[settings guide](https://www.letsparley.io/operations/deployment/#app-settings-in-compose)
to choose between project `.env`, an override and a mounted file. Set
`PARLEY_HOST_PORT` on manifests that support it to change the published
loopback port. Keep `BASE_URL` in sync with the browser origin.

| Variable | Required | Default | Meaning |
|---|---|---|---|
| `DATABASE_URL` | yes | — | Postgres connection string |
| `DATABASE_ALLOW_PLAINTEXT` | no | `false` | Accept a `DATABASE_URL` that may talk to Postgres unencrypted. Boot refuses `sslmode` absent / `disable` / `allow` / `prefer` without it; use `?sslmode=verify-full&sslrootcert=…` instead wherever the link is not host-local |
| `BASE_URL` | no | `http://localhost:8080` | The address users reach Parley at. Drives cookie `Secure` and the WebSocket origin check. |
| `PORT` | no | `8080` | Listen port |
| `LOG_LEVEL` | no | `info` | `debug` / `info` / `warn` / `error` |
| `TRUST_PROXY_HEADERS` | no | `false` | Trust canonical `X-Forwarded-For` only from allowlisted proxy hops — see below |
| `TRUSTED_PROXY_CIDRS` | with proxy trust | — | Comma-separated CIDRs for every trusted immediate/intermediate proxy hop |
| `POD_NAME` | no | random per process | Names this instance on the rows recording who is in a room, so a row that outlives the process it came from can be traced back to it. On Kubernetes the chart fills it from the pod name; nothing else needs to set it |
| `IDENTITY_IP_HOURLY_LIMIT` | no | `50` | Open-mode identity creations per verified client address (an IPv6 client is its /64) per hour |
| `IDENTITY_GLOBAL_HOURLY_LIMIT` | no | `500` | Open-mode identity creations across the instance per hour |
| `SPACE_LIMIT_PER_IDENTITY` | no | `50` | Spaces an identity may create |
| `SESSION_LIMIT_PER_SPACE` | no | `500` | Sessions a space may contain |
| `DECK_LIMIT_PER_SPACE` | no | `20` | Saved card decks a space may keep |
| `STORY_LIMIT_PER_SESSION` | no | `500` | Stories a planning-poker session may contain |
| `LINK_LIMIT_PER_SESSION` | no | `20` | Live signed links a room may hold at once |
| `LINK_REDEMPTION_IP_HOURLY_LIMIT` | no | `50` | Signed-link redemptions per verified client address (an IPv6 client is its /64) per hour, budgeted separately from open-mode identity creation |
| `AUTH_MODE` | no | `open` | `open` for no accounts, `oidc` to sign in through an identity provider |
| `OIDC_ISSUER` | with `oidc` | — | Issuer base URL, the one serving `/.well-known/openid-configuration` |
| `OIDC_CLIENT_ID` | with `oidc` | — | Client ID registered with the provider |
| `OIDC_CLIENT_SECRET` | no | — | Client secret. Leave unset for a public-client registration; PKCE carries the flow either way |
| `OIDC_SCOPES` | no | `profile email` | Extra scopes; `openid` is always requested |
| `OIDC_ORG_CLAIM` | no | `groups` | The `id_token` claim carrying the caller's groups, matched against each org's registered claim value at every sign-in |
| `PARLEY_DEFAULT_ORG_CLAIM` | no | — | Points the built-in default org at one of your provider's groups, so a fresh instance has something to match |
| `PARLEY_BOOTSTRAP_ADMIN` | no | — | `issuer\|subject` pair granted admin of the default org on first sign-in. Without it a fresh `oidc` instance has no admin and no way to make one |

Boot logs print the derived settings (`cookie_secure`, `allowed_ws_origin`)
so a misconfiguration is visible in the first three lines.

## Reverse proxy (HTTPS + WebSockets)

**Caddy** needs one line — it handles WebSockets and TLS automatically:

```
parley.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

**nginx** needs the upgrade headers and a read timeout longer than a quiet
standup speaker (Parley pings every 25s, so 75s is safe):

```nginx
location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_read_timeout 75s;
    proxy_send_timeout 75s;
}
```

Use the [proxy environment example](https://www.letsparley.io/operations/reverse-proxy/#configure-parley-for-the-proxy)
to set `BASE_URL` and both trust settings. Docker can present a host proxy
as the Compose bridge gateway. Use the address Parley sees, and keep the
default `TRUST_PROXY_HEADERS=false` for direct access.

Get this one the right way round, because it is wrong in both directions:

- **Directly reachable, trust enabled** — only peers in `TRUSTED_PROXY_CIDRS`
  can supply an address. Do not include client-reachable networks in that list.
- **Behind a proxy, left `false`** — every visitor arrives wearing the proxy's
  address, so the throttle counts them all as one client and eight wrong
  guesses lock the whole internet out of that space for a minute.
- **Several proxy hops** — list every hop CIDR. Parley walks
  `X-Forwarded-For` right-to-left through trusted hops and selects the first
  untrusted address. Malformed chains and headers from untrusted immediate
  peers are ignored; `X-Real-IP` and `True-Client-IP` are never used.

Both `deploy/k8s/deployment.yaml` and `docker-compose.yml` default it to `false`.
Enable it only after replacing the example topology with your proxy CIDRs.

## Kubernetes

Use a dedicated PostgreSQL 13+ database with `pgcrypto` available and a
non-owner application role. Grant CREATE on the database and USAGE and CREATE
on the target schema. Follow the [database checks, Secret and CA setup](https://www.letsparley.io/operations/kubernetes/)
to create `parley` and `parley-ca` and save `parley-ca.yaml`. Use
`sslmode=verify-full` with the matching hostname and mounted CA.

```sh
helm install parley oci://ghcr.io/lets-parley/charts/parley --version 0.38.0 \
  -f parley-ca.yaml --set database.existingSecret=parley \
  --set baseURL=https://parley.example.com
```

Pin `--version`. Without it Helm resolves to whatever the registry currently
calls newest, so the same command gives you a different Parley next month.

It refuses to render rather than hand you a deployment that cannot work: a
moving image tag, a fractional replica count, an unset database Secret name, OIDC
with neither `auth.oidc.existingSecret` nor `auth.oidc.publicClient` chosen, or
ingress TLS under an `http://` base URL all fail at `helm template` time with a
message saying why. A public client is a supported registration — Parley uses
PKCE — but which one you have has to be said out loud, so a values merge that
drops the secret cannot quietly turn a confidential client into a public one. `helm test` then checks the
Service actually routes to a pod that is ready — which means it reached Postgres
*and* is holding the `LISTEN` it hears other replicas on. It fails if either is
down.

For plain Kubernetes, apply `deploy/k8s/deployment.yaml` with the
[CA volume patch](https://www.letsparley.io/operations/kubernetes/#bring-your-own-postgres).

Two things in it are load-bearing rather than stylistic. `strategy:
RollingUpdate` with `maxUnavailable: 0`, so a rollout never drops below the
replica count. And the liveness probe hits `/healthz`, which never touches the
database, because a DB blip must not restart the pod and drop every WebSocket.

Parley runs on more than one replica: WebSocket fanout goes through Postgres
`LISTEN`/`NOTIFY`, presence and the join-code throttle are rows in Postgres, and
pods that boot together serialize their migrations behind an advisory lock. The
chart defaults to one replica, so an upgrade never doubles a running install's
pods behind your back; `--set replicaCount=2` opts in. This needs **chart 0.4.1 or
newer** — every published chart before it refuses `replicaCount > 1` at render
time, so pass `--version 0.38.0` when you scale up. Above one replica the
chart also renders a PodDisruptionBudget and a topology spread constraint — a
budget in front of a single pod would deadlock the drain it was meant to
survive. Each replica opens up to 10 pooled Postgres connections plus one for
the fanout listener, so size `max_connections` for `replicas × 11` (12 per pod
briefly at boot, while it holds the migration lock on its own connection).

One thing to expect during a rollout: the new pod migrates the database before
the old pods are gone, so the old version briefly serves against a newer schema.
Migrations are additive, so it keeps working, and an old pod that restarts in
that window comes back normally and is replaced moments later. Roll forward —
rolling back onto an image older than the migrations that have run is refused,
by design.

## Sign-in

Parley runs in one of two modes, set by `AUTH_MODE` and fixed at boot.

**`open`** is the default and the original: no accounts at all. People type a
name and take a seat. Nothing to administer, nothing to
provision, and a stranger with the link and the join code is a participant.

**`oidc`** hands sign-in to your identity provider. There is no vendor-specific
code in Parley — it is a plain OpenID Connect relying party that reads the
issuer's discovery document, so anything speaking OIDC works and switching
providers is a change of configuration:

```sh
AUTH_MODE=oidc
OIDC_ISSUER=https://keycloak.example.com/realms/yourteam
OIDC_CLIENT_ID=parley
OIDC_CLIENT_SECRET=...   # omit for a public client

OIDC_ORG_CLAIM=groups                     # claim carrying the caller's groups
PARLEY_DEFAULT_ORG_CLAIM=parley-users     # group the default org answers to
PARLEY_BOOTSTRAP_ADMIN=https://keycloak.example.com/realms/yourteam|8f2c...
```

An OIDC instance maps groups to organizations, so those last three matter on a
first run: without `PARLEY_BOOTSTRAP_ADMIN` nobody is an admin of the default
org and nobody can create the first one. The full mapping story — claim
matching, revocation tombstones, custody — is in
[Organizations and claim mapping](https://www.letsparley.io/operations/organizations/).

Register `<BASE_URL>/auth/callback` as the redirect URI with your provider, and
allow the `openid`, `profile`, and `email` scopes. Sign-in uses the
authorization code flow with PKCE; the ID token's signature, audience, expiry,
and nonce are all verified before an account is touched.

Two things worth knowing before you switch a running instance:

- **The anonymous door closes.** With a provider configured, the endpoint that
  mints a nameless identity is refused outright — otherwise signing in would be
  optional and therefore pointless.
- **Ordinary anonymous sessions stop working under OIDC.** Switching back
  to open mode can restore access for unexpired sessions. Signed-link guests
  retain their scoped access, so review outstanding links. New federated
  accounts can rejoin an existing space with its join code. Prior votes and
  entries stay with the original records.

Names come from the provider's claims — `name`, then `preferred_username`, then
the local part of `email` — and refresh on every sign-in, so a rename upstream
follows the person onto the roster. Signing out ends the Parley session only; it
does not sign anyone out of the identity provider.

## Security model

In `open` mode Parley has **no user accounts**. A space is guarded by a shared
join code, not by identity: anyone holding the code can join, see the roster,
vote, and write their own standup entry. Joins are broadcast to the room, so
lurking is visible. Open mode is trusted-network-only. A public deployment
needs a join code or an external SSO/authentication proxy in front of the whole
instance, plus ingress abuse controls.

Join codes work the same either way. Identity says who you are; the code says
which room you may enter. Signing in does not by itself get anyone into a
space — per-user and per-team access to a space is still on the roadmap.

New join codes are 8 characters from a 25-character alphabet (older 6-character codes keep working at the space door), and wrong guesses
are throttled per client address. They are stored **readable** in the database
on purpose: a join code is meant to be read off the space page by any member
and passed on, the way a Meet or Zoom code is, so hashing it would only mean
nobody could ever see it again. Treat a database dump as disclosing the join
codes of every space — but not any member's identity. Session cookies remain
opaque random tokens stored hashed, so a backup still contains no credentials
that impersonate a person. Any member can read and share the code;
only an owner can mint a new one (retiring the old one), add one to an open
space, or open the space entirely.

What Parley does enforce: acting in a space requires having joined it; a
protected space refuses joins without the code; session existence is never
disclosed to non-members; story creation, editing, reordering, selection and
deletion plus session controls are facilitator-only and server-checked; active
WebSockets close with policy code 1008 when their shared-store token is revoked
or expires.

Found something? Use
[private vulnerability reporting](https://github.com/lets-parley/parley/security/advisories/new)
or email
[security@letsparley.io](mailto:security@letsparley.io), rather than opening a
public issue.

## Backups

Follow the [backup and recovery procedure](https://www.letsparley.io/operations/backups-and-recovery/)
to schedule encrypted dumps, retain recovery keys separately and test a restore
before upgrading. Restore into an empty database and keep Parley stopped until
you have verified the data and reconciled access, deletions and pending jobs.
`docker compose down -v` deletes the database volume.

## Upgrading

**Compose:** follow the [verified upgrade procedure](https://www.letsparley.io/operations/upgrading/#upgrade-a-tagged-compose-install).
Back up Postgres and your deployment files, verify the new release manifest, and
replace it in the existing project directory. The example checks the running
database volume and supports a local `docker-compose.override.yml`. Keep the existing `.env` and
project name. If the upgrade ran migrations and you need to roll back, restore
the matching backup.
Merge the release's Compose sign-in mappings and review previously ignored auth
and bootstrap settings first. Remove stale `AUTH_MODE=open` from the shell and
project `.env` if a service `env_file` or mounted file should require sign-in.
After the upgrade, verify the mode at `/api/auth` and test sign-in before
opening access. See the
[Compose upgrade and secret mount guide](https://www.letsparley.io/security/authentication/#compose-sign-in-and-upgrades).

**On Kubernetes:** re-run the install as an upgrade, pinning the new chart
version and keeping the values you set the first time, then confirm the pods
actually rolled rather than assuming they did:

```sh
helm upgrade parley oci://ghcr.io/lets-parley/charts/parley --version 0.38.0 \
  --reuse-values
kubectl rollout status deploy/parley
helm test parley
curl -s https://parley.example.com/version
```

Under ArgoCD or Flux, neither `--reuse-values` nor `helm test` exists, and
`helm template` prints none of the chart's `NOTES.txt` warnings — the
[GitOps notes](https://www.letsparley.io/operations/gitops/) cover what to do
instead.

**Postgres:** the compose file pins `postgres:16-alpine` on purpose. Major
Postgres upgrades (16 → 17) are not automatic: `pg_dump` with the old
version, start fresh with the new one, restore. Never just change the tag on
an existing volume.

## Troubleshooting

- **`docker compose up` fails with `set POSTGRES_PASSWORD in .env`.**
  For a new volume, generate a password with `openssl rand -hex 24` and set
  `POSTGRES_PASSWORD` in `.env`. For an existing volume recover the original
  credentials. Changing `.env` cannot reset a database password.
- **Permanent "reconnecting" banner.** The WebSocket origin check is rejecting
  your browser. Set `BASE_URL` to the exact address in your address bar (scheme,
  host, and port) and restart. Behind nginx, also confirm the Upgrade/Connection
  headers from the snippet above.
- **You set a name but every refresh forgets you.** `BASE_URL` is `https` but
  you're browsing over plain `http`, so the browser drops the Secure cookie.
  Serve over HTTPS or set an `http` BASE_URL.
- **`/readyz` fails but `/healthz` is fine.** Usually the app is up and Postgres
  isn't — check the `db` container and `DATABASE_URL`. If Postgres is healthy,
  the other cause is that this instance lost its listener for cross-instance
  session changes; it reconnects on its own, and the log line naming the
  reconnect says so.
- **"that join code doesn't match this space".** Codes are 8 characters (older spaces may keep a 6-character code) and
  case-insensitive; spaces and hyphens are ignored. After eight wrong tries
  from one address, wait a minute before trying again.
- **Nobody can start the standup.** The rotation is built from whoever has the
  session open, so everyone joins first, then the facilitator starts.

## Development

You need Go (the version in `go.mod`) and Node 26, the major CI installs;
`npm test` fails on Node 24.

```sh
# a throwaway Postgres for the test suite
docker run -d --rm --name parley-test -p 5432:5432 \
  -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test postgres:16-alpine

(cd web && npm ci && npm run build)          # embedded assets; required before go build/test
export TEST_DATABASE_URL=postgres://test:test@localhost:5432/test
go vet ./...
go test -p 1 -race ./...
(cd web && npm run lint && npm test)         # oxlint, then the Vitest suite
cd web && npm run dev                        # Vite dev server, proxies /api and /ws to :8080
```

Database tests fail, rather than skip, when `TEST_DATABASE_URL` is unset;
`PARLEY_SKIP_DB_TESTS=1` is the only opt-out, and CI rejects it. `-p 1`
matters: the tests share one database and migrate it, so running packages in
parallel makes them fight over the schema. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the full test policy.

### Layout

| Path | What lives there |
|---|---|
| `cmd/parley` | main — config, boot, graceful shutdown |
| `internal/api` | HTTP router, identity, spaces, sessions, join codes |
| `internal/poker`, `internal/standup`, `internal/retro` | the session kinds |
| `internal/session` | the registry the kinds plug into, plus CSV |
| `internal/hub` | WebSocket fan-out and presence |
| `internal/store` | Postgres queries |
| `internal/db/migrations` | numbered SQL, applied at boot |
| `web` | Vite + React frontend, embedded into the binary |

Session kinds are self-contained packages registered into a `session.Registry`
in `internal/api/router.go`. Adding one takes three steps — the package, a
migration seeding its `session_kinds` row, and an entry in
`web/src/lib/kinds.ts` — written up in
[Adding a session kind](https://www.letsparley.io/project/contributing/#adding-a-session-kind).

## Roadmap

Nothing is promised, and the order will change. [ROADMAP.md](ROADMAP.md) is the
maintained roadmap, and the
[site roadmap](https://www.letsparley.io/project/roadmap/) is generated from it.
See the [project board](https://github.com/orgs/Lets-Parley/projects/1) and
linked issues for live status.

## Contributing

Questions and early designs belong in
[Discussions](https://github.com/lets-parley/parley/discussions); Issues track
accepted, actionable work. Pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md), [GOVERNANCE.md](GOVERNANCE.md), and the
[Code of Conduct](CODE_OF_CONDUCT.md).

For a first contribution, browse the [issues tagged `good first issue`](https://github.com/Lets-Parley/Parley/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
A label can outlast a claim or pull request. Ask a maintainer to confirm an issue is available before starting.

A few things that make review quick:

- Open an issue before a large change, so nobody builds the wrong thing twice.
- `go test -p 1 ./...`, `npm test` and `npm run lint` pass.
- A behavior change comes with a test that fails without it.
- Migrations are additive and numbered; never edit one that has shipped.
- Every commit carries a DCO sign-off created with `git commit -s`.

## License

[MIT](LICENSE)
