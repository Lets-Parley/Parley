# Ordered poker vote delivery

From a clean checkout on Linux with Node and Go matching CI and Docker running:

```sh
ulimit -v 6291456
scripts/benchmark-vote-delivery.sh > vote-delivery.json
```

The command rebuilds the embedded web UI and Parley server. It starts a fresh
digest-pinned PostgreSQL container for each of three trials. To use native
PostgreSQL 16.16 with the `pgcrypto` and `pg_stat_statements` extensions
installed, pass `-pg-bin /path/to/postgresql/bin`. The address-space limit
above applies to each host process. The fixture runs at most two Parley
processes and sets `GOMAXPROCS=4` for each process and the Go client.

Each case starts real Parley processes on loopback and creates a synthetic
room through the API. It seeds 1, 100, or 500 unsplit, unestimated stories
directly in disposable Postgres. The long-notes case uses 400 ASCII characters
per story. All 12 distinct space members connect through the normal WebSocket
route to replica A. The fixture waits for full presence, casts six warm-up
votes, then records 60 sequential votes, rotating the members and alternating
3 and 5 each rotation. Auto-reveal stays off. Each measured vote must reach
all 12 clients before the next one is sent.

For the two-replica case, B has no viewers in the measured poker room. A
separate standup socket on B confirms receipt of a real notification before
and after measurements. Notifications sent by A before the standup update
must have passed B's ordered listener by that point. The standup only serves
as a fence and contributes no grouped poker story SELECTs.

The fixture checks the selected story, round version, complete participation
set, and exact session version as each vote arrives. It checks hidden values
and tallies on received poker snapshots and checks the final state with an
authorized GET after reading SQL counts. A separate eight-vote burst resets
the round first, accepts coalescing, and requires the final committed
participation set on every socket.

## Read a report

- `http_ms` runs from sending the vote to completion of the HTTP response.
- `all_decoded_ms` runs from the same point to the last socket's JSON decode.
  It includes loopback transport and twelve readers in one Go process. Browser
  rendering and internet delays need separate measurements.
- `json_bytes_by_client` measures the application JSON before framing or
  compression. `story_selects` is the change in grouped story SELECTs from
  `pg_stat_statements`, excluding startup, warm-up, the final GET, and the burst.

The command writes JSON with every measured vote, every client's frame length,
versions, burst skips, SQL counts, build and runtime metadata, and the first
error on failure. It prints nearest-rank p50 and p95 summaries to stderr.
Compare runs using the same fixture, toolchains, and machine. CI checks byte
ceilings, story SELECT counts, and convergence, and uploads the JSON as
`vote-delivery`. Latency is reported for comparison.

The fixture measures single-room delivery. The sustained workload and
deployment recovery benchmark are tracked in [#1264](https://github.com/Lets-Parley/Parley/issues/1264).

## Baseline on December 12, 2026

The Parley server code was at [55f09a6](https://github.com/Lets-Parley/Parley/tree/55f09a6c82a1035bca244726e4912df3f00462b9).
The fixture ran on Linux 6.18.64 amd64 with nine visible logical CPUs on an
Intel Xeon Platinum 8573C, Go 1.26.12, Node 26.15.0, and native PostgreSQL
16.16. Each row pools 180 votes across three fresh clusters. The three bursts
skipped 5, 3, and 2 intermediate versions per client and all readers reached
the final version. The fixture recorded zero errors.

| Stories | Note chars | Replicas | Bytes p50 / p95 | HTTP ms p50 / p95 | All decoded ms p50 / p95 | Story SELECTs |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0 | 1 | 3,994 / 3,995 | 3.44 / 8.60 | 3.60 / 8.78 | 180 |
| 100 | 0 | 1 | 55,557 / 55,560 | 5.25 / 11.24 | 9.23 / 15.15 | 180 |
| 500 | 0 | 1 | 264,761 / 264,763 | 14.09 / 29.22 | 27.44 / 49.95 | 180 |
| 500 | 400 | 1 | 464,760 / 464,763 | 17.10 / 38.31 | 36.02 / 98.36 | 180 |
| 500 | 0 | 2 | 264,760 / 264,762 | 19.77 / 83.16 | 39.78 / 117.87 | 360 |
