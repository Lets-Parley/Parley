# Ordered poker vote delivery

Use a clean Linux checkout, the Node and Go versions from CI, and a running
Docker installation.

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

In the two-replica case, B has no viewers in the measured poker room. A
standup member on B supplies an ordered LISTEN fence before and after the
timed votes. The fixture checks both replicas for delivery failures, repairs,
and listener reconnects during the window. It also requires B to receive
one notification per timed vote plus the final fence. Failed sends can
be retried after the fence arrives. The fixture rejects an invalid window
and preserves its partial JSON report.
All twelve measured poker sockets belong to space members on A.

The fixture checks the selected story, round version, complete participation
set, and exact session version as each vote arrives. Hidden-value checks
cover recognized poker snapshots, and a fresh authorized GET confirms the
final state. The separate eight-vote burst runs in the single-story,
single-replica case of each trial. It resets the round first, accepts
coalescing, and requires the final committed participation set on every socket.

## Read a report

- `http_ms` runs from sending the vote to completion of the HTTP response.
- `all_decoded_ms` runs from the same point to the last socket's JSON decode.
  It includes loopback transport and twelve readers in one Go process. Browser
  rendering and internet delays need separate measurements.
- `json_bytes_by_client` measures the application JSON before framing or
  compression. `story_selects` is the change in grouped story SELECTs from
  `pg_stat_statements`. The fixture totals every fingerprint with the
  `parley:poker-story-snapshot` SQL marker. Startup, warm-up, both calibration
  reads, and the separate burst are outside the measured delta.
- Before warm-up and after the measured votes, an authorized GET must each
  account for one marked query. The report records those counts and the
  fingerprints it observed. A reset or eviction of statement statistics
  invalidates the case. After calibration, a measured interval can have zero
  full snapshot reads.

Guarded reports use format 3. Every case records its `window_valid` state.
Invalid cases omit `story_selects` and keep any partial observations under
`diagnostic_votes`. The fixture requires explicit failure and repair series
for both delivery paths, plus receipt and reconnect counters. On these
disposable replicas, failure, repair, and reconnect counts must be zero
after warm-up. A notification receipt can precede a failed peer snapshot read.

A rejected case records its `window_error` and any counter samples it collected
under `diagnostic_delivery_open` and `diagnostic_delivery_close`, keyed by
replica. Missing observations may leave one or both fields absent. Successful
reports carry the fixture's internal guard verdict. To retain the separate
failure log, run `scripts/benchmark-vote-delivery.sh > vote-delivery.json 2> vote-delivery.log`
and save the disposable process logs at the path printed on failure.

Run the comparison with two complete guarded reports from the same workload
and a comparable machine and toolchain.

~~~sh
go run ./internal/votebench -compare before.json after.json
~~~

The comparison rejects earlier formats, incomplete or invalid windows,
and rows missing valid story query IDs. It rejects nonpositive elapsed times
or frame sizes, frames above the case's byte budget, and different frame
sizes within one vote. The first case of each trial must record a
`burst_final_version` nine versions past the last ordered vote (one reset,
then eight votes) and twelve numeric `burst_skipped_versions_by_client`
observations from after the reset. A client can skip zero through seven
versions. The other cases have no burst.
The comparison also requires consistent trial and vote counts and matching
Go and PostgreSQL toolchains, CPU model, kernel, address-space limit,
and concurrency. Compare builds using the same workload and host setup.
CI checks byte ceilings, story SELECT counts,
and convergence, and uploads the JSON as `vote-delivery`. The summary reports
latency distributions for comparison.

The fixture measures single-room delivery. The sustained workload and
deployment recovery benchmark are tracked in [#1264](https://github.com/Lets-Parley/Parley/issues/1264).

## Historical format 1 baseline on December 12, 2026

Recreate this workload in format 3 before comparing it with an optimized build.

The server build used [55f09a6](https://github.com/Lets-Parley/Parley/tree/55f09a6c82a1035bca244726e4912df3f00462b9)
with the SQL marker from this benchmark. The fixture ran on Linux 6.18.64
amd64 with nine visible logical CPUs on an Intel Xeon Platinum 8573C,
Go 1.26.12, Node 26.15.0 for the embedded UI, and native PostgreSQL 16.16.
Each row pools 180 vote samples and 2,160 client-frame byte observations
across three fresh clusters. Both calibrations passed for every case.
All readers reached the final version in each of the three bursts.

| Stories | Note chars | Replicas | Bytes p50 / p95 | HTTP ms p50 / p95 | All decoded ms p50 / p95 | Story SELECTs |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 0 | 1 | 3,993 / 3,996 | 2.94 / 17.89 | 3.14 / 20.10 | 180 |
| 100 | 0 | 1 | 55,561 / 55,561 | 5.45 / 15.48 | 8.83 / 22.66 | 180 |
| 500 | 0 | 1 | 264,760 / 264,761 | 10.00 / 28.72 | 22.40 / 48.01 | 180 |
| 500 | 400 | 1 | 464,760 / 464,761 | 12.77 / 26.07 | 27.68 / 46.72 | 180 |
| 500 | 0 | 2 | 264,759 / 264,760 | 9.52 / 20.75 | 22.14 / 31.53 | 360 |

An earlier calibrated run stopped after an HTTP timeout. The table uses the
complete rerun with the same settings.
