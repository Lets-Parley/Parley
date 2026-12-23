package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"go/version"
	"math"
	"os"
	"slices"
	"strings"
)

func (r deliveryReport) validateEnvironment() error {
	if err := r.Machine.validate(); err != nil {
		return err
	}
	if r.OS != "linux" || strings.TrimSpace(r.Arch) == "" || r.CPUs < 1 || r.Workers != 4 ||
		r.Build["GOOS"] != r.OS || r.Build["GOARCH"] != r.Arch {
		return errors.New("missing or inconsistent OS, architecture, or concurrency metadata")
	}
	if !version.IsValid(r.Go) || !version.IsValid(r.FixtureGo) {
		return errors.New("missing or invalid Go toolchain metadata")
	}
	if cgo := r.Build["CGO_ENABLED"]; cgo != "0" && cgo != "1" {
		return errors.New("missing or invalid CGO configuration")
	}
	switch r.Arch {
	case "amd64":
		if tune := r.Build["GOAMD64"]; tune != "v1" && tune != "v2" && tune != "v3" && tune != "v4" {
			return errors.New("missing or invalid AMD64 build target")
		}
	case "arm64":
		if !strings.HasPrefix(r.Build["GOARM64"], "v8.") && !strings.HasPrefix(r.Build["GOARM64"], "v9.") {
			return errors.New("missing or invalid ARM64 build target")
		}
	}
	if r.PostgresMode != "native" && r.PostgresMode != "container" {
		return errors.New("missing or invalid PostgreSQL mode")
	}
	return nil
}

func validateVoteSample(s sample, previous int64) error {
	if s.Version <= 0 || (previous != 0 && s.Version-previous != 1) {
		return errors.New("nonpositive or nonconsecutive version")
	}
	if !(s.HTTPMS > 0 && s.AllDecodedMS > 0) || math.IsInf(s.HTTPMS, 0) || math.IsInf(s.AllDecodedMS, 0) {
		return errors.New("invalid elapsed time")
	}
	if len(s.Bytes) != members || s.Bytes[0] <= 0 {
		return errors.New("missing or nonpositive frame size")
	}
	// Each of the twelve members gets the same snapshot, from the same
	// broadcast. Sizes can change between votes.
	for _, bytes := range s.Bytes[1:] {
		if bytes != s.Bytes[0] {
			return errors.New("inconsistent frame sizes within a vote")
		}
	}
	return nil
}

func (r row) validateBurst(lastOrdered int64) error {
	if r.BurstFinal == nil || *r.BurstFinal <= lastOrdered || *r.BurstFinal-lastOrdered != 1+burstVotes {
		return errors.New("missing or invalid burst final version")
	}
	if len(r.BurstSkipped) != members {
		return fmt.Errorf("expected %d burst skip observations, got %d", members, len(r.BurstSkipped))
	}
	for i, skipped := range r.BurstSkipped {
		if skipped == nil || *skipped < 0 || *skipped >= burstVotes {
			return fmt.Errorf("missing or invalid burst skip observation for client %d", i+1)
		}
	}
	return nil
}

// Validate report structure and the fixture's verdict before printing either report.
func (r deliveryReport) validateComparisonInput() error {
	if r.Format != guardedReportFormat {
		return fmt.Errorf("report format %d does not attest to guarded format %d", r.Format, guardedReportFormat)
	}
	if r.Error != "" {
		return fmt.Errorf("benchmark failed: %s", r.Error)
	}
	if err := r.validateEnvironment(); err != nil {
		return err
	}
	if r.TrialCount < 1 || r.TrialCount > 10 || len(r.Trials) != r.TrialCount ||
		r.VotesPerCase < 1 || r.VotesPerCase > 1000 || r.Members != members || r.Warmup != warmupVotes {
		return errors.New("missing or invalid workload counts")
	}
	for i, trial := range r.Trials {
		if strings.TrimSpace(trial.Postgres) == "" || trial.Postgres != r.Trials[0].Postgres {
			return fmt.Errorf("trial %d has missing or inconsistent PostgreSQL version metadata", i+1)
		}
		if len(trial.Cases) != len(matrix) {
			return fmt.Errorf("trial %d does not contain the full matrix", i+1)
		}
		for j, row := range trial.Cases {
			if !row.WindowValid || row.StorySelects == nil || len(row.DiagnosticVotes) != 0 ||
				row.WindowError != "" || row.DiagnosticDeliveryOpen != nil || row.DiagnosticDeliveryClose != nil ||
				row.PreCalibrationStorySelects != 1 || row.PostCalibrationStorySelects != 1 {
				return fmt.Errorf("trial %d case %d lacks a valid measured window", i+1, j+1)
			}
			// pg_stat_statements skips query ID zero. JSON null entries also
			// decode to zero in []int64.
			if len(row.StoryQueryIDs) == 0 || slices.Contains(row.StoryQueryIDs, 0) {
				return fmt.Errorf("trial %d case %d lacks valid story query IDs", i+1, j+1)
			}
			w := matrix[j]
			if row.Stories != w.Stories || row.NoteChars != w.NoteChars || row.Replicas != w.Replicas {
				return fmt.Errorf("trial %d case %d does not match the workload matrix", i+1, j+1)
			}
			if len(row.Votes) != r.VotesPerCase || *row.StorySelects < 0 ||
				*row.StorySelects > int64(r.VotesPerCase*w.Replicas) {
				return fmt.Errorf("trial %d case %d has invalid sample or story read counts", i+1, j+1)
			}
			var previous int64
			for k, sample := range row.Votes {
				if err := validateVoteSample(sample, previous); err != nil {
					return fmt.Errorf("trial %d case %d vote %d: %w", i+1, j+1, k+1, err)
				}
				if sample.Bytes[0] > w.byteBudget {
					return fmt.Errorf("trial %d case %d vote %d: application JSON exceeded %d-byte budget", i+1, j+1, k+1, w.byteBudget)
				}
				previous = sample.Version
			}
			if j == 0 {
				if err := row.validateBurst(previous); err != nil {
					return fmt.Errorf("trial %d case %d: %w", i+1, j+1, err)
				}
			} else if row.BurstFinal != nil || row.BurstSkipped != nil {
				return fmt.Errorf("trial %d case %d contains burst evidence outside the burst case", i+1, j+1)
			}
		}
	}
	return nil
}

func readComparableReport(path string) (deliveryReport, error) {
	var report deliveryReport
	data, err := os.ReadFile(path)
	if err != nil {
		return report, err
	}
	if err := json.Unmarshal(data, &report); err != nil {
		return report, fmt.Errorf("%s: %w", path, err)
	}
	if err := report.validateComparisonInput(); err != nil {
		return report, fmt.Errorf("%s: %w", path, err)
	}
	return report, nil
}

func compareReports(basePath, candidatePath string) error {
	base, err := readComparableReport(basePath)
	if err != nil {
		return err
	}
	candidate, err := readComparableReport(candidatePath)
	if err != nil {
		return err
	}
	if base.Machine != candidate.Machine || base.OS != candidate.OS || base.Arch != candidate.Arch ||
		base.CPUs != candidate.CPUs || base.Workers != candidate.Workers {
		return errors.New("reports have incompatible machine or concurrency metadata")
	}
	if base.Go != candidate.Go || base.FixtureGo != candidate.FixtureGo || base.PostgresMode != candidate.PostgresMode ||
		base.Trials[0].Postgres != candidate.Trials[0].Postgres {
		return errors.New("reports have incompatible Go or PostgreSQL toolchains")
	}
	for _, setting := range []string{"CGO_ENABLED", "GOAMD64", "GOARM64"} {
		if base.Build[setting] != candidate.Build[setting] {
			return fmt.Errorf("reports have different %s build settings", setting)
		}
	}
	if base.TrialCount != candidate.TrialCount || base.VotesPerCase != candidate.VotesPerCase {
		return errors.New("reports must have the same trial and vote counts")
	}
	fmt.Fprintf(os.Stderr, "Baseline %s\n", basePath)
	reportSummary(base.Trials)
	fmt.Fprintf(os.Stderr, "Candidate %s\n", candidatePath)
	reportSummary(candidate.Trials)
	return nil
}
