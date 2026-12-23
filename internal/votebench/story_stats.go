package main

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// The marker lives inside the statement, where PostgreSQL retains it in the
// representative query text. Formatting and fingerprint changes can happen
// without changing what the fixture counts.
const storySnapshotMarker = "/* parley:poker-story-snapshot */"

type storyReadStats struct {
	calls       int64
	queryIDs    []int64
	deallocated int64
	resetAt     time.Time
}

func readStoryStats(ctx context.Context, db *pgx.Conn) (storyReadStats, error) {
	var s storyReadStats
	err := db.QueryRow(ctx, `
		select observed.calls, observed.query_ids, info.dealloc, info.stats_reset
		from pg_stat_statements_info info
		cross join (
			select coalesce(sum(calls), 0)::bigint as calls,
			       coalesce(array_agg(distinct queryid order by queryid), '{}') as query_ids
			from pg_stat_statements
			where dbid = (select oid from pg_database where datname = current_database())
			  and strpos(query, $1) > 0
		) observed`, storySnapshotMarker).Scan(&s.calls, &s.queryIDs, &s.deallocated, &s.resetAt)
	if err != nil {
		return s, fmt.Errorf("reading poker story query statistics: %w", err)
	}
	return s, nil
}

func (before storyReadStats) delta(after storyReadStats) (int64, error) {
	if before.deallocated != after.deallocated || !before.resetAt.Equal(after.resetAt) || after.calls < before.calls {
		return 0, errors.New("pg_stat_statements counters were reset or evicted during the fixture")
	}
	return after.calls - before.calls, nil
}

func (r room) calibrateStoryReads(ctx context.Context, db *pgx.Conn, before storyReadStats, voted []string) (storyReadStats, error) {
	env, err := r.snapshot(ctx)
	if err != nil {
		return before, fmt.Errorf("reading the calibration snapshot: %w", err)
	}
	if err := r.check(env, voted); err != nil {
		return before, fmt.Errorf("checking the calibration snapshot: %w", err)
	}
	after, err := readStoryStats(ctx, db)
	if err != nil {
		return after, err
	}
	calls, err := before.delta(after)
	if err != nil {
		return after, err
	}
	if calls != 1 || len(after.queryIDs) == 0 {
		return after, fmt.Errorf("story SELECT calibration: observed %d calls for one authorized full snapshot, want 1", calls)
	}
	return after, nil
}
