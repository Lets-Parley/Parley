# bundle-v1 golden vectors

**`TEST-ONLY-signing.key` is a published test key (seed bytes 0x00..0x1f). Never
trust it on a real instance.** Its public half is `TEST-ONLY-signing.pub`.

The committed binaries let the Go reference implementation and JavaScript SDK
check the same input and compare their packed and signed output byte for byte.
The small `input/plugin.wasm` is the eight-byte header of an empty WASM version
1 module. It is packed with a manifest, UI script and slots to exercise the
optional files. The large vector appends 140,000 deterministic padding bytes
(`(7 * i) % 251`, with `i` starting at zero) to the same header so the gzip
body crosses multiple 65,535-byte stored-block boundaries. The padding is
opaque bundle data. Neither test loads or runs the large input as a plugin.

From the repository root with Node 26 (the CI version), generate and compare
both inputs, signed bundles and digests in a temporary directory.

```sh
(
  set -eu
  vectors=sdk/abi/bundle-v1
  out=$(mktemp -d)
  trap 'rm -rf "$out"' EXIT
  node "$vectors/regenerate.mjs" "$out"
  for vector in . large; do
    for file in input/plugin.wasm expected.parley expected.digest; do
      cmp "$vectors/$vector/$file" "$out/$vector/$file"
    done
  done
)
```

CI runs this byte comparison in the SDK tests. The Go golden test independently
packs and verifies each committed input, checking the committed bundle bytes
and the digest pinned in Go.

```sh
node --test sdk/plugin-sdk/test/bundle.test.mjs
go test -p 1 ./internal/plugin/bundle -run Golden
```

Review any intentional vector change against the bundle format and both packers
before copying the regenerated files into the checkout. The Go test's
`-update` flag rewrites expected output files from the committed inputs,
while the digest literals remain fixed until explicitly updated.
