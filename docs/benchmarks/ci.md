# CI timing and coverage

[Baseline](ci-baseline.csv) covers the latest 20 completed runs per event at sampling
on December 31, 2026. All were first attempts. Seven PR runs failed. The cohorts
start on different dates. The sample includes 12 PR branches and excludes pending
runs. Gate time runs from creation to completion of the required gate. Runner
seconds sum job durations excluding skipped jobs and the separate CodeQL workflow.

| Event | Gate seconds, median (range) | Total runner minutes |
| --- | ---: | ---: |
| PR | 1219.5 (140–4053) | 1792.9 |
| Merge group | 1140.5 (787–2649) | 1916.5 |
| Main push | 1081 (814–1834) | 1890.0 |

## Historical replay and trial criteria

The after column models fixed job starts and unchanged gate scheduling delays.
No live treatment measurements are available. The 37.3% gross runner reduction
combines instant cancellation and perfect reuse in this sample only. Lookup,
checkout, cancellation delays and cache changes can reduce that saving.

| Intervention and metric | Before | Modeled after | Live after | Acceptance |
| --- | ---: | ---: | --- | --- |
| Audit report validation | Empty input accepted | Reject | Pending | Clean and allowed reports pass, malformed and blocked reports fail |
| Cancel superseded PRs, total runner minutes | 1792.9 | 1342.5 immediate, 1371.1 with 30s delay | Pending | 15% reduction per matched burst |
| Queue reuse, median runner minutes per hit | 95.5 | 12.4 | Pending | 70% reduction |
| Move inventory and vote benchmark, median successful queue gate seconds | 1140.5 | 1047.5 | Pending | 45s paired median reduction |
| Early web audit, seconds to advisory failure in run 4366 | 655 | 36 | Pending | 80% reduction |
| FIPS discovery, median separate step seconds | 10 | 0 | Pending | 5s reduction in complete job |

Eight PR revisions overlapped their successors. Cancellation clips job durations
at successor creation plus the assumed delay. All 20 pushes followed matching
successful queue runs by 3–29 seconds, measured from workflow updated_at to push created_at. Two matching queue runs predate the queue sample. Reuse removes the designated jobs and
conditional steps. Moving the Go steps adds their observed duration to plugindev
and subtracts it from go before recalculating the last finish. Paired merge-gate
savings ranged from −41 to 101 seconds with median 87.5. PR median gate time
was unchanged. The audit case measures first feedback only.

## Collection and rollout

Use an authenticated GitHub CLI with read access and Python 3.11 or newer.
Collect each arm separately. Add `--logs` while logs are available for cache
messages. Missing cache evidence is unknown. Start offsets include prerequisite
work. Subtract the latest prerequisite completion to measure scheduler delay.
For reruns, timing starts at attempt start and only repeated jobs count.

```sh
python3 scripts/measure-ci.py 53002898059 > /tmp/ci-example.jsonl
python3 scripts/measure-ci.py $(tail -n +2 docs/benchmarks/ci-baseline.csv | cut -d, -f1) > /tmp/ci-baseline.jsonl
```

Main pushes use `verified-push` only on the initial attempt after matching the
exact commit and successful queue gate. Runs 4459, 4464 and 4467 each matched
and passed full validation during observation. Missing or stale evidence selects
full CI. If a partial retry inherits reduced validation, choose **Re-run all jobs**
to refresh the decision. Set `REUSE_QUEUE` to false to restore observation mode.

Use isolated trial branches with one workflow change per comparison, without
deployments. Compare equivalent source, toolchains, cache conditions and load.
Interleave five baseline/treatment pairs plus an unchanged control. Extend to
ten pairs if the median paired gain is within the control variation. Report
inconclusive results if noise persists. Record median, range, paired differences,
failures, retries, cancellations, missing data and actual gate and runner times.

Exercise rapid PR updates and older reruns, independent PRs, queue and push
events, unavailable evidence, warm and cold Go caches including a subsequent
PR after a go.sum change, and clean and failing audits. Verify test identities,
uncached execution, FIPS settings, mutation counts, vote artifacts and gate
outcomes. Reject coverage loss or latest-head and fallback regressions beyond
control noise. Repeat in a common production window with at least 20 completed
runs of each event and include the observed event mix.
