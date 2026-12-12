# Published-release recovery preflight

This extends the [ordered vote fixture](vote-delivery.md) with a restart and a
backup restore of one synthetic poker room. The room has 500 stories, with
400-character notes. Two Parley processes hold an owner, a regular member,
and a link guest on three WebSockets.

Run on Linux amd64 with Docker, the repository's Go toolchain, and local
PostgreSQL 16.16 with `pgcrypto` installed. The command extracts the
binary from the public 0.27.0 image and verifies its checksum before running
the fixture against native, disposable PostgreSQL.

~~~sh
ulimit -v 6291456
binary_dir=$(mktemp -d)
container=$(docker create --platform linux/amd64 \
  ghcr.io/lets-parley/parley@sha256:379b127dda68d01464ac9205955bb79b707edd87fcd01626e4fb164a087f4c3c)
trap 'docker rm "$container" >/dev/null; rm -rf "$binary_dir"' EXIT
docker cp "$container:/parley" "$binary_dir/parley"
printf '%s  %s\n' \
  2b36f2557c5dc38de65335efb58224cd29bdbde5ca455fe498eb1f306179d07f \
  "$binary_dir/parley" | sha256sum -c
go run -p 1 ./internal/votebench -recovery -parley "$binary_dir/parley" \
  -pg-bin "$(pg_config --bindir)" > recovery.json
~~~

Cast one hidden vote on A. Stop A while B stays active, cast a second hidden
vote on B, then restart A and reconnect the owner. Reveal through A and require
the revealed round to reach all three sockets. Check that the member export
includes both votes and that the guest cannot export or see space and
organization identifiers.

Take a PostgreSQL custom-format dump. Provision a separate cluster, restore
before starting Parley, and compare the version and audience projections
through the API. Require the recovered member CSV to match byte for byte and
check the guest export refusal again. The fixture removes its disposable
clusters when the run passes and prints the retained logs directory if it fails.

## Recorded run

Linux 6.18.64 amd64, Go 1.26.12 for the fixture, the 0.27.0 release executable
above, and PostgreSQL 16.16. The address-space cap applied per process.
Version 5 and all 11,459 CSV bytes matched after recovery.

| Interval | Observed |
| --- | ---: |
| Stop A, vote through B, restart A, and reconnect to current state | 256 ms |
| Write the database dump | 808 ms |
| Initialize a clean cluster, restore, boot Parley, and verify access and data | 1,382 ms |

The [sustained workload](https://github.com/Lets-Parley/Parley/issues/1264)
still requires a 1 GiB deployment budget, simultaneous rooms, browser paint
timings, and repeated restart and restore runs under load.
