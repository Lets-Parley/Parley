package api

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/dbtest"
)

type resetTimer struct {
	truncate string
	end      time.Time
	count    int
}

type truncateKey struct{}

func (r *resetTimer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryStartData) context.Context {
	if q.SQL == r.truncate {
		r.count++
		return context.WithValue(ctx, truncateKey{}, true)
	}
	return ctx
}

func (r *resetTimer) TraceQueryEnd(ctx context.Context, _ *pgx.Conn, q pgx.TraceQueryEndData) {
	if ctx.Value(truncateKey{}) == true && q.Err == nil {
		r.end = time.Now()
	}
}

func BenchmarkSchemaReset(b *testing.B) {
	ctx := b.Context()
	dsn := strings.TrimSpace(os.Getenv(dbtest.EnvDSN))
	if dsn == "" {
		b.Fatal("set TEST_DATABASE_URL to a disposable PostgreSQL database")
	}
	cfg, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		b.Fatal(err)
	}
	timer := new(resetTimer)
	cfg.ConnConfig.Tracer = timer
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		b.Fatal(err)
	}
	defer pool.Close()
	observer, err := pgxpool.New(ctx, dsn)
	if err != nil {
		b.Fatal(err)
	}
	defer observer.Close()
	s := testSchema{pool: pool}
	if err := s.rebuild(ctx); err != nil {
		b.Fatal(err)
	}
	timer.truncate = s.truncate
	var versions int
	if err := observer.QueryRow(ctx, "select count(*) from migrations").Scan(&versions); err != nil || versions == 0 {
		b.Fatalf("migration ledger: %d %v", versions, err)
	}
	var truncate, restore time.Duration
	for b.Loop() {
		b.StopTimer()
		if _, err := observer.Exec(ctx, `update orgs set name='Changed' where slug='default';
 update session_kinds set display='Changed' where kind='poker'`); err != nil {
			b.Fatal(err)
		}
		var id int
		if err := observer.QueryRow(ctx, `insert into plugin_events(topic,payload) values('bench','{}') returning id`).Scan(&id); err != nil || id != 1 {
			b.Fatalf("event identity: %d %v", id, err)
		}
		timer.count = 0
		b.StartTimer()
		start := time.Now()
		err := s.reset(ctx)
		end := time.Now()
		b.StopTimer()
		if err != nil || timer.count != 1 {
			b.Fatalf("reset: %v, truncations: %d", err, timer.count)
		}
		truncate += timer.end.Sub(start)
		restore += end.Sub(timer.end)
		var ok bool
		err = observer.QueryRow(ctx, `select not exists(select from plugin_events)
 and (select last_value=1 and not is_called from plugin_events_id_seq)
 and exists(select from orgs where slug='default' and name='Default')
 and exists(select from session_kinds where kind='poker' and display='Planning Poker')
 and (select count(*) from migrations)=$1`, versions).Scan(&ok)
		if err != nil || !ok {
			b.Fatalf("reset did not restore clean state: %v", err)
		}
		b.StartTimer()
	}
	b.ReportMetric(float64(truncate.Nanoseconds())/float64(b.N), "truncate-ns/op")
	b.ReportMetric(float64(restore.Nanoseconds())/float64(b.N), "restore-ns/op")
}
