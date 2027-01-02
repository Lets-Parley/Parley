# API schema reset measurements

Run only on a disposable PostgreSQL database. The benchmark drops and rebuilds
the public schema. Set `TEST_DATABASE_URL` to the disposable database and
leave `PARLEY_SKIP_DB_TESTS` unset. Build the embedded frontend first.

```sh
go test -p 1 -parallel 1 -count=1 -run '^$' -bench '^BenchmarkSchemaReset$' -benchtime=10x ./internal/api
```

## Local comparison

On December 31, 2026, a single Linux amd64 host ran ten fresh PostgreSQL
16.15 Alpine containers sequentially with Podman. Each had two CPUs and 1 GiB
of memory. A used the default ext4 volume. B added
`--tmpfs /var/lib/postgresql/data:rw,size=512m`. Both data and WAL mount
types were checked with `df -PTk` and the server reported fsync and synchronous
commit on. Docker documents the [temporary mount lifecycle](https://docs.docker.com/engine/storage/tmpfs/).
Storage for deployed databases must survive container replacement.

The same Go 1.26.12 test binary built at e97a0970 with the benchmark ran with
GOMAXPROCS=2, a 6 GiB per-process address-space limit and one test at a time.
Each fresh container ran four tests, then the benchmark in a new process.
Fixture setup and readback are outside the reset timer. The tracer measures
time through completion of [TRUNCATE](https://www.postgresql.org/docs/16/sql-truncate.html)
and attributes the remainder to pool handling and seed restoration.
The four tests cover session link creation, session link authorization,
sign-in with a missing mapping table and session membership authorization.

| Trial | Storage | Four tests (s) | Mean reset (ms) |
| --- | --- | ---: | ---: |
| 1 | A | 12.16 | 1107 |
| 2 | B | 6.48 | 278 |
| 3 | B | 5.11 | 299 |
| 4 | A | 10.05 | 1100 |
| 5 | A | 10.45 | 1059 |
| 6 | B | 6.79 | 280 |
| 7 | B | 6.75 | 283 |
| 8 | A | 13.19 | 1119 |
| 9 | A | 10.24 | 1301 |
| 10 | B | 6.10 | 282 |

Median reset time fell from 1107 ms (1059–1301) to 282 ms (278–299).
Median four-test time fell from 10.45 s (10.05–13.19) to 6.48 s (5.11–6.79).
All 40 tests and 100 measured resets passed with no skips or retries.
These results exclude image startup, compilation and the race detector.
They do not establish a hosted CI speedup or a safe size for every job.
