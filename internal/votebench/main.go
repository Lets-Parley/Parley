// Command votebench measures HTTP-to-WebSocket voting delivery using disposable data.
package main

import (
	"context"
	"debug/buildinfo"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"runtime"
	"slices"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"golang.org/x/sync/errgroup"
)

const (
	warmupVotes = 6
	burstVotes  = 8
)

type workload struct {
	Stories    int `json:"stories"`
	NoteChars  int `json:"note_chars"`
	Replicas   int `json:"replicas"`
	byteBudget int
}

var matrix = []workload{
	{Stories: 1, Replicas: 1, byteBudget: 8 * 1024},
	{Stories: 100, Replicas: 1, byteBudget: 64 * 1024},
	{Stories: 500, Replicas: 1, byteBudget: 300 * 1024},
	{Stories: 500, NoteChars: 400, Replicas: 1, byteBudget: 500 * 1024},
	{Stories: 500, Replicas: 2, byteBudget: 300 * 1024},
}

type sample struct {
	Version      int64   `json:"version"`
	HTTPMS       float64 `json:"http_ms"`
	AllDecodedMS float64 `json:"all_decoded_ms"`
	Bytes        []int   `json:"json_bytes_by_client"`
}

type row struct {
	workload
	WindowValid                 bool                        `json:"window_valid"`
	StorySelects                *int64                      `json:"story_selects,omitempty"`
	PreCalibrationStorySelects  int64                       `json:"pre_calibration_story_selects"`
	PostCalibrationStorySelects int64                       `json:"post_calibration_story_selects"`
	StoryQueryIDs               []int64                     `json:"story_query_ids"`
	Votes                       []sample                    `json:"votes,omitempty"`
	DiagnosticVotes             []sample                    `json:"diagnostic_votes,omitempty"`
	BurstFinal                  *int64                      `json:"burst_final_version,omitempty"`
	BurstSkipped                []*int64                    `json:"burst_skipped_versions_by_client,omitempty"`
	WindowError                 string                      `json:"window_error,omitempty"`
	DiagnosticDeliveryOpen      map[string]deliveryCounters `json:"diagnostic_delivery_open,omitempty"`
	DiagnosticDeliveryClose     map[string]deliveryCounters `json:"diagnostic_delivery_close,omitempty"`
}

func (r *row) invalidate() {
	r.WindowValid = false
	r.StorySelects = nil
	r.DiagnosticVotes, r.Votes = r.Votes, nil
}

type trialResult struct {
	Postgres string `json:"postgres"`
	Cases    []row  `json:"cases"`
}

func millis(d time.Duration) float64 { return float64(d) / float64(time.Millisecond) }

func (r *room) burst(ctx context.Context, out *row) error {
	if _, err := request(ctx, r.origin, http.MethodPost, r.path()+"/actions/reset", r.people[0].cookie,
		nil, nil, http.StatusNoContent); err != nil {
		return err
	}
	r.version++
	r.round++
	if _, err := r.collect(ctx, time.Time{}, nil); err != nil {
		return err
	}
	skippedBefore := make([]int64, len(r.readers))
	for i, sub := range r.readers {
		skippedBefore[i] = sub.skipped
	}
	var voted []string
	group, voteCtx := errgroup.WithContext(ctx)
	start := make(chan struct{})
	for i := range burstVotes {
		voted = append(voted, r.people[i].ID)
		group.Go(func() error {
			<-start
			return r.vote(voteCtx, i, "3")
		})
	}
	close(start)
	if err := group.Wait(); err != nil {
		return err
	}
	r.version += int64(len(voted))
	if _, err := r.collect(ctx, time.Time{}, voted); err != nil {
		return err
	}
	out.BurstFinal = &r.version
	for i, sub := range r.readers {
		skipped := sub.skipped - skippedBefore[i]
		out.BurstSkipped = append(out.BurstSkipped, &skipped)
	}
	return nil
}

func runCase(ctx context.Context, db *pgx.Conn, dsn, dir, binary string, c workload, index, votes int) (out row, err error) {
	out.workload = c
	var deliveryBefore, deliveryAfter deliveryWindow
	defer func() {
		if err != nil {
			out.invalidate()
			out.WindowError = err.Error()
			out.DiagnosticDeliveryOpen = deliveryBefore.diagnostics()
			out.DiagnosticDeliveryClose = deliveryAfter.diagnostics()
		}
	}()
	a, err := startReplica(ctx, dir, binary, dsn, "A")
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, a.stop()) }()
	r, err := makeRoom(ctx, db, a.url, c, index)
	if err != nil {
		return out, err
	}
	// No sockets or peer are running yet. The GET must account for exactly one
	// observed full snapshot, independent of how many ordered votes later use it.
	initial, err := readStoryStats(ctx, db)
	if err != nil {
		return out, err
	}
	calibrated, err := r.calibrateStoryReads(ctx, db, initial, nil)
	if err != nil {
		return out, err
	}
	out.PreCalibrationStorySelects = 1
	out.StoryQueryIDs = calibrated.queryIDs

	var b *replica
	if c.Replicas == 2 {
		b, err = startReplica(ctx, dir, binary, dsn, "B")
		if err != nil {
			return out, err
		}
		defer func() { err = errors.Join(err, b.stop()) }()
	}
	for _, who := range r.people {
		sub, err := connect(ctx, r.origin, r.id, who)
		if err != nil {
			return out, err
		}
		defer sub.close()
		r.readers = append(r.readers, sub)
	}
	if _, err := r.collect(ctx, time.Time{}, nil); err != nil {
		return out, fmt.Errorf("settling room presence: %w", err)
	}
	var fenceID string
	var fenceSub *socket
	var fenceVersion int64
	if b != nil {
		owner := r.people[0]
		fenceID, err = createRoom(ctx, a.url, r.space, "standup", owner)
		if err != nil {
			return out, err
		}
		fenceSub, err = connect(ctx, b.url, fenceID, owner)
		if err != nil {
			return out, err
		}
		defer fenceSub.close()
		if err := db.QueryRow(ctx, "select version from sessions where id = $1", fenceID).Scan(&fenceVersion); err != nil {
			return out, err
		}
		ready, cancel := context.WithTimeout(ctx, 10*time.Second)
		_, err = fenceSub.await(ready, fenceID, fenceVersion, 1)
		cancel()
		if err != nil {
			return out, fmt.Errorf("settling fence presence: %w", err)
		}
	}

	var before storyReadStats
	voted := make([]string, 0, members)
	for n := range warmupVotes + votes {
		if n == warmupVotes {
			if b != nil {
				if err := r.fence(ctx, fenceSub, fenceID, http.MethodDelete, "", fenceVersion+1); err != nil {
					return out, fmt.Errorf("warming up the idle replica: %w", err)
				}
			}
			deliveryBefore, err = sampleDeliveryWindow(ctx, a.url, b)
			if err != nil {
				return out, fmt.Errorf("sampling delivery counters before measured votes: %w", err)
			}
			if err := deliveryBefore.requireCleanOpening(); err != nil {
				return out, fmt.Errorf("unclean delivery window after warm-up: %w", err)
			}
			before, err = readStoryStats(ctx, db)
			if err != nil {
				return out, err
			}
			if _, err := calibrated.delta(before); err != nil {
				return out, err
			}
		}
		voter := n % members
		if n < members {
			voted = append(voted, r.people[voter].ID)
		}
		value := []string{"3", "5"}[(n/members)%2]
		start := time.Now()
		if err := r.vote(ctx, voter, value); err != nil {
			return out, err
		}
		httpMS := millis(time.Since(start))
		r.version++
		s, err := r.collect(ctx, start, voted)
		if err != nil {
			return out, err
		}
		if n >= warmupVotes {
			s.HTTPMS = httpMS
			out.Votes = append(out.Votes, s)
			if err := validateVoteSample(s, r.version-1); err != nil {
				return out, err
			}
			if slices.Max(s.Bytes) > c.byteBudget {
				return out, fmt.Errorf("application JSON exceeded %d-byte budget: %v", c.byteBudget, s.Bytes)
			}
		}
	}
	if b != nil {
		if err := r.fence(ctx, fenceSub, fenceID, http.MethodPost, "/reopen", fenceVersion+2); err != nil {
			return out, fmt.Errorf("draining the idle replica: %w", err)
		}
	}
	after, err := readStoryStats(ctx, db)
	if err != nil {
		return out, err
	}
	deliveryAfter, err = sampleDeliveryWindow(ctx, a.url, b)
	if err != nil {
		return out, fmt.Errorf("sampling delivery counters after measured votes: %w", err)
	}
	if err := deliveryBefore.validate(deliveryAfter, votes); err != nil {
		return out, fmt.Errorf("invalid ordered delivery window: %w", err)
	}
	storySelects, err := before.delta(after)
	if err != nil {
		return out, err
	}
	out.StoryQueryIDs = after.queryIDs
	if budget := int64(c.Replicas * votes); storySelects > budget {
		return out, fmt.Errorf("story SELECT delta %d exceeded budget %d", storySelects, budget)
	}
	if _, err := r.calibrateStoryReads(ctx, db, after, voted); err != nil {
		return out, fmt.Errorf("checking fresh authorized read after measurement: %w", err)
	}
	out.PostCalibrationStorySelects = 1
	if index == 0 {
		if err := r.burst(ctx, &out); err != nil {
			return out, fmt.Errorf("checking burst convergence: %w", err)
		}
	}
	out.StorySelects, out.WindowValid = &storySelects, true
	return out, nil
}

func runTrial(ctx context.Context, binary, pgBin string, votes int) (out trialResult, err error) {
	dir, err := os.MkdirTemp("", "parley-vote-bench-")
	if err != nil {
		return out, err
	}
	defer func() {
		if err == nil {
			err = os.RemoveAll(dir)
		} else {
			fmt.Fprintf(os.Stderr, "disposable benchmark logs: %s\n", dir)
		}
	}()
	dsn, stop, err := temporaryPostgres(ctx, dir, pgBin)
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, stop()) }()
	db, err := postgresReady(ctx, dsn)
	if err != nil {
		return out, err
	}
	defer db.Close(context.Background())
	if _, err := db.Exec(ctx, "create extension pg_stat_statements"); err != nil {
		return out, err
	}
	if err := db.QueryRow(ctx, "show server_version").Scan(&out.Postgres); err != nil {
		return out, err
	}
	for i, c := range matrix {
		caseDir := filepath.Join(dir, fmt.Sprintf("case-%d", i+1))
		if err := os.Mkdir(caseDir, 0700); err != nil {
			return out, err
		}
		r, err := runCase(ctx, db, dsn, caseDir, binary, c, i, votes)
		out.Cases = append(out.Cases, r)
		if err != nil {
			return out, fmt.Errorf("case %d (%d stories, %d note chars, %d replicas): %w",
				i+1, c.Stories, c.NoteChars, c.Replicas, err)
		}
	}
	return out, nil
}

func percentiles[T int | float64](samples []T) [2]T {
	slices.Sort(samples)
	return [2]T{samples[(len(samples)*50+99)/100-1], samples[(len(samples)*95+99)/100-1]}
}

func reportSummary(all []trialResult) {
	fmt.Fprintln(os.Stderr, "stories notes replicas votes story_selects bytes(p50/p95) http_ms(p50/p95) all_decoded_ms(p50/p95)")
	for i := range matrix {
		var httpMS, decoded []float64
		var bytes []int
		var reads int64
		for _, trial := range all {
			if i >= len(trial.Cases) {
				continue
			}
			r := trial.Cases[i]
			if !r.WindowValid || r.StorySelects == nil {
				continue
			}
			reads += *r.StorySelects
			for _, s := range r.Votes {
				bytes = append(bytes, s.Bytes...)
				httpMS = append(httpMS, s.HTTPMS)
				decoded = append(decoded, s.AllDecodedMS)
			}
		}
		if len(httpMS) > 0 {
			c := matrix[i]
			fmt.Fprintf(os.Stderr, "%7d %5d %8d %5d %13d %14v %16.2f %21.2f\n",
				c.Stories, c.NoteChars, c.Replicas, len(httpMS), reads, percentiles(bytes), percentiles(httpMS), percentiles(decoded))
		}
	}
}

const guardedReportFormat = 3

type deliveryReport struct {
	Format       int               `json:"format"`
	OS           string            `json:"os"`
	Arch         string            `json:"arch"`
	CPUs         int               `json:"logical_cpus"`
	Workers      int               `json:"gomaxprocs"`
	Go           string            `json:"go"`
	Machine      machineProfile    `json:"machine"`
	FixtureGo    string            `json:"fixture_go"`
	PostgresMode string            `json:"postgres_mode"`
	TrialCount   int               `json:"trial_count"`
	VotesPerCase int               `json:"votes_per_case"`
	Build        map[string]string `json:"parley_build"`
	Trials       []trialResult     `json:"trials"`
	Warmup       int               `json:"warmup_votes_per_case"`
	Members      int               `json:"members"`
	Error        string            `json:"error,omitempty"`
}

func run() error {
	binary := flag.String("parley", "", "path to the Parley binary built from this checkout")
	pgBin := flag.String("pg-bin", "", "directory with native PostgreSQL tools (defaults to a pinned Docker image)")
	trials := flag.Int("trials", 3, "fresh PostgreSQL clusters")
	votes := flag.Int("votes", 60, "measured sequential votes per case")
	compare := flag.Bool("compare", false, "compare two complete guarded reports")
	flag.Parse()
	if *compare {
		if flag.NArg() != 2 {
			return errors.New("compare requires a baseline and candidate JSON report")
		}
		return compareReports(flag.Arg(0), flag.Arg(1))
	}
	if *binary == "" || *trials < 1 || *trials > 10 || *votes < 1 || *votes > 1000 {
		return errors.New("require -parley, 1–10 trials and 1–1000 votes per case")
	}
	info, err := buildinfo.ReadFile(*binary)
	if err != nil {
		return fmt.Errorf("reading Parley build metadata: %w", err)
	}
	machine, err := readMachineProfile()
	if err != nil {
		return err
	}
	postgresMode := "container"
	if *pgBin != "" {
		postgresMode = "native"
	}
	report := deliveryReport{
		Format: guardedReportFormat, OS: runtime.GOOS, Arch: runtime.GOARCH, CPUs: runtime.NumCPU(),
		Workers: 4, Go: info.GoVersion, Machine: machine, FixtureGo: runtime.Version(),
		PostgresMode: postgresMode, TrialCount: *trials, VotesPerCase: *votes, Build: make(map[string]string), Warmup: warmupVotes, Members: members,
	}
	for _, setting := range info.Settings {
		switch setting.Key {
		case "vcs.revision", "vcs.time", "vcs.modified", "CGO_ENABLED", "GOOS", "GOARCH", "GOAMD64", "GOARM64":
			report.Build[setting.Key] = setting.Value
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	runtime.GOMAXPROCS(report.Workers)
	for range *trials {
		result, err := runTrial(ctx, *binary, *pgBin, *votes)
		report.Trials = append(report.Trials, result)
		if err != nil {
			report.Error = err.Error()
			break
		}
	}
	if report.Error == "" {
		reportSummary(report.Trials)
	}
	encoder := json.NewEncoder(os.Stdout)
	encoder.SetIndent("", "  ")
	if err := encoder.Encode(report); err != nil {
		return err
	}
	if report.Error != "" {
		return errors.New(report.Error)
	}
	return nil
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
