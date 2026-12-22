# Lean Coffee

A reference ceremony for plugin authors. Teams propose topics, rank them by
private vote, timebox each discussion and copy a recap. See the
[facilitator guide](../../site/src/content/docs/features/lean-coffee.mdx)
for the meeting rules, limits and cleanup steps.

## Build and test

Use Node.js 22.18 or later, Make, curl, gzip, tar and sha256sum. From the
repository root, run these commands inside a memory-limited development
environment. The first build downloads checksummed Extism JS and Binaryen
tools through [extism.mk](../../sdk/plugin-sdk/extism.mk).

```sh
node --test --test-concurrency=1 plugins/lean-coffee/test/domain/*.test.mjs
make -C plugins/lean-coffee test
make -C plugins/lean-coffee bundle KEY="$HOME/.config/parley/release.key"
```

The first command exercises the meeting rules without compiling WebAssembly.
The second builds and tests the package. The last signs
`plugins/lean-coffee/dist/lean-coffee-0.1.1.parley`. Omit `KEY` to build an
unsigned local artifact. The host shows the cup icon only for a trusted signed bundle. Follow the [authoring guide](../../site/src/content/docs/reference/build-your-first-plugin.mdx)
to generate a key, upload and install. Change the plugin name, kind and
version when distributing your own fork. Kind names are unique across the
instance.

## Follow a ballot through the plugin

1. [The manifest](manifest.json) declares the room kind and POST actions.
   The host checks `facilitatorOnly` on transitions such as `close-voting`.
   Participants can send `set-ballot` while voting is open.
2. [The voting form](ui/ballot.js) sends the complete selection, for example
   `{"ids":["t1","t3"]}`, through the [room bridge](ui/base.js). Sending
   `{"ids":[]}` withdraws it. Resetting the checkboxes only changes the draft.
3. [The guest](guest.js) loads the session's record through
   [the KV adapter](adapters/storage.js). [The domain](domain/meeting.js)
   checks the stage and accepts at most three distinct existing topic IDs.
   It replaces the ballot for the user supplied by the host. A refusal leaves
   the stored record alone. A quota refusal also leaves the prior vote intact.
4. Every viewer receives the same `projectMeeting` output. It omits ballots,
   voter identities and interim counts. On close, the domain sorts by score,
   preserves submission order for ties and discards the individual votes.
   The continue check uses a round number so late votes cannot cross rounds.
5. [Domain tests](test/domain/meeting.test.mjs) compare the public view before
   and after a vote, then check the revealed order and stored data. When
   changing the protocol, check both what the room sees and what persists.

## Change the room

Edit [the UI sources](ui/) and rebuild. [The UI builder](build-ui.mjs)
inlines Tabletop tokens, local fonts and room styles into `ui.js`. The
frame listens for state and theme changes. The countdown runs locally between
snapshots. Only a facilitator action advances the stage. The guest build
concatenates modules in Makefile order and strips named export prefixes.
Keep domain code independent of the host and DOM.

## Operate and distribute

The grants are `session:read`, `session:act` and `kv` scoped to `meeting`.
The install shares 1 MiB across rooms. Copy the recap and use **Clear meeting**
before ending or deleting the room. Deleting the room leaves its plugin data
behind. Clearing replaces the record with a small marker. See
[plugin operations](../../site/src/content/docs/operations/plugins.mdx)
for trust and removal.

The release workflow packages Lean Coffee separately from the application.
Use the signed bundle after checking the publisher's key independently.
The `-UNSIGNED.parley` fallback has no publisher signature and the default
trust policy rejects it. See [release verification](../../site/src/content/docs/security/supply-chain.mdx#release-inventory-and-plugin-trust).
