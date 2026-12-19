package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func TestInvalidWindowOmitsMeasuredCounts(t *testing.T) {
	count := int64(2)
	row := row{WindowValid: true, StorySelects: &count, Votes: []sample{{Version: 7}}}
	row.invalidate()
	raw, err := json.Marshal(row)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	if string(fields["window_valid"]) != "false" || fields["story_selects"] != nil ||
		fields["votes"] != nil || fields["diagnostic_votes"] == nil {
		t.Fatalf("invalid window leaked measured evidence: %s", raw)
	}
}

func TestCompareRejectsInvalidOrUnversionedClaim(t *testing.T) {
	delivery := func() deliveryReport {
		good := deliveryReport{
			Format: guardedReportFormat, Members: members, Warmup: warmupVotes,
			OS: "linux", Arch: "amd64", CPUs: 8, Workers: 4,
			Go: "go1.26.12", FixtureGo: "go1.26.12", PostgresMode: "native",
			TrialCount: 1, VotesPerCase: 2,
			Machine: machineProfile{CPUModel: "synthetic x86", KernelRelease: "6.1.0", AddressSpaceLimit: "6442450944"},
			Build:   map[string]string{"GOOS": "linux", "GOARCH": "amd64", "CGO_ENABLED": "1", "GOAMD64": "v1"},
		}
		trial := trialResult{Postgres: "16.16"}
		frames := make([]int, members)
		for i := range frames {
			frames[i] = 300
		}
		for i, workload := range matrix {
			count := int64(0)
			c := row{
				workload: workload, WindowValid: true, StorySelects: &count,
				PreCalibrationStorySelects: 1, PostCalibrationStorySelects: 1,
				StoryQueryIDs: []int64{-23, 42},
				Votes:         []sample{{Version: 7, HTTPMS: 1, AllDecodedMS: 2, Bytes: slices.Clone(frames)}, {Version: 8, HTTPMS: 2, AllDecodedMS: 3, Bytes: slices.Clone(frames)}},
			}
			if i == 0 {
				final := c.Votes[1].Version + 1 + burstVotes
				c.BurstFinal = &final
				for member := range members {
					skipped := int64(member % burstVotes)
					c.BurstSkipped = append(c.BurstSkipped, &skipped)
				}
			}
			trial.Cases = append(trial.Cases, c)
		}
		good.Trials = []trialResult{trial}
		return good
	}
	save := func(t *testing.T, report deliveryReport) string {
		t.Helper()
		data, err := json.Marshal(report)
		if err != nil {
			t.Fatal(err)
		}
		path := filepath.Join(t.TempDir(), "report.json")
		if err := os.WriteFile(path, data, 0600); err != nil {
			t.Fatal(err)
		}
		return path
	}
	baseline := save(t, delivery())
	if err := compareReports(baseline, baseline); err != nil {
		t.Fatalf("valid report with a real zero was rejected: %v", err)
	}
	for _, tc := range []struct {
		name   string
		change func(*deliveryReport)
		want   string
	}{
		{"legacy", func(r *deliveryReport) { r.Format = 1 }, "report format 1"},
		{"unspecified version", func(r *deliveryReport) { r.Format = 0 }, "report format 0"},
		{"invalid with numeric evidence", func(r *deliveryReport) { r.Trials[0].Cases[0].WindowValid = false }, "valid measured window"},
		{"missing count", func(r *deliveryReport) { r.Trials[0].Cases[0].StorySelects = nil }, "valid measured window"},
		{"null story query IDs", func(r *deliveryReport) { r.Trials[0].Cases[0].StoryQueryIDs = nil }, "lacks valid story query IDs"},
		{"empty story query IDs", func(r *deliveryReport) { r.Trials[0].Cases[0].StoryQueryIDs = []int64{} }, "lacks valid story query IDs"},
		{"zero story query ID", func(r *deliveryReport) { r.Trials[0].Cases[0].StoryQueryIDs = []int64{-23, 0} }, "lacks valid story query IDs"},
		{"error with nominally valid window", func(r *deliveryReport) { r.Trials[0].Cases[0].WindowError = "delivery failed" }, "valid measured window"},
		{"missing burst", func(r *deliveryReport) {
			r.Trials[0].Cases[0].BurstFinal = nil
			r.Trials[0].Cases[0].BurstSkipped = nil
		}, "missing or invalid burst final version"},
		{"burst final before reset and votes", func(r *deliveryReport) { *r.Trials[0].Cases[0].BurstFinal -= 1 }, "missing or invalid burst final version"},
		{"missing skips", func(r *deliveryReport) { r.Trials[0].Cases[0].BurstSkipped = nil }, "expected 12 burst skip observations"},
		{"partial skips", func(r *deliveryReport) { r.Trials[0].Cases[0].BurstSkipped = r.Trials[0].Cases[0].BurstSkipped[:11] }, "expected 12 burst skip observations"},
		{"null skip", func(r *deliveryReport) { r.Trials[0].Cases[0].BurstSkipped[0] = nil }, "invalid burst skip observation"},
		{"negative skip", func(r *deliveryReport) { *r.Trials[0].Cases[0].BurstSkipped[0] = -1 }, "invalid burst skip observation"},
		{"impossible skip", func(r *deliveryReport) { *r.Trials[0].Cases[0].BurstSkipped[0] = burstVotes }, "invalid burst skip observation"},
		{"burst in non-burst case", func(r *deliveryReport) {
			r.Trials[0].Cases[4].BurstFinal = r.Trials[0].Cases[0].BurstFinal
			r.Trials[0].Cases[4].BurstSkipped = r.Trials[0].Cases[0].BurstSkipped
		}, "burst evidence outside the burst case"},
		{"top-level error", func(r *deliveryReport) { r.Error = "timed out" }, "benchmark failed"},
		{"version 2 without the stronger evidence contract", func(r *deliveryReport) { r.Format = 2 }, "report format 2"},
		{"zero HTTP time", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[0].HTTPMS = 0 }, "invalid elapsed time"},
		{"zero decoded time", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[0].AllDecodedMS = 0 }, "invalid elapsed time"},
		{"zero frames", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[0].Bytes[0] = 0 }, "nonpositive frame size"},
		{"inconsistent frames", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[0].Bytes[1]++ }, "inconsistent frame sizes"},
		{"oversize frames", func(r *deliveryReport) {
			frameSizes := r.Trials[0].Cases[0].Votes[0].Bytes
			for i := range frameSizes {
				frameSizes[i] = matrix[0].byteBudget + 1
			}
		}, "exceeded 8192-byte budget"},
		{"nonpositive version", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[0].Version = 0 }, "nonpositive or nonconsecutive version"},
		{"version gap", func(r *deliveryReport) { r.Trials[0].Cases[0].Votes[1].Version++ }, "nonpositive or nonconsecutive version"},
		{"negative reads", func(r *deliveryReport) { *r.Trials[0].Cases[0].StorySelects = -1 }, "invalid sample or story read counts"},
		{"unmatched sample count", func(r *deliveryReport) { r.VotesPerCase++ }, "invalid sample or story read counts"},
		{"missing workload", func(r *deliveryReport) { r.VotesPerCase = 0 }, "invalid workload counts"},
		{"missing trial count", func(r *deliveryReport) { r.TrialCount = 0 }, "invalid workload counts"},
		{"missing CPU", func(r *deliveryReport) { r.Machine.CPUModel = "" }, "missing CPU model"},
		{"missing Go", func(r *deliveryReport) { r.FixtureGo = "" }, "missing or invalid Go"},
		{"missing database version", func(r *deliveryReport) { r.Trials[0].Postgres = "" }, "PostgreSQL version metadata"},
		{"different machine", func(r *deliveryReport) { r.Machine.KernelRelease = "6.1.1" }, "incompatible machine"},
		{"different Go", func(r *deliveryReport) { r.FixtureGo = "go1.26.11" }, "incompatible Go"},
		{"different database version", func(r *deliveryReport) { r.Trials[0].Postgres = "16.15" }, "incompatible Go or PostgreSQL"},
		{"different workload", func(r *deliveryReport) {
			r.VotesPerCase = 1
			for i := range r.Trials[0].Cases {
				r.Trials[0].Cases[i].Votes = r.Trials[0].Cases[i].Votes[:1]
			}
			*r.Trials[0].Cases[0].BurstFinal -= 1
		}, "same trial and vote counts"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			report := delivery()
			tc.change(&report)
			path := save(t, report)
			if err := compareReports(baseline, path); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want %q, got %v", tc.want, err)
			}
		})
	}
}

func TestComparisonRejectsMatchingCorruptReports(t *testing.T) {
	report := deliveryReport{Format: guardedReportFormat, Members: members, Warmup: warmupVotes}
	raw, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "matching-corrupt.json")
	if err := os.WriteFile(path, raw, 0600); err != nil {
		t.Fatal(err)
	}
	if err := compareReports(path, path); err == nil {
		t.Fatal("matching invalid reports must not pass comparison")
	}
}
