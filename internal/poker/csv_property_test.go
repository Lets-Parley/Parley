package poker

import (
	"bytes"
	"encoding/csv"
	"slices"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/session"
)

func FuzzPokerCSV(f *testing.F) {
	f.Add("ABC-1", "Ordinary story", "7", false)
	f.Add("a,b", "quoted \"story\"\nsecond line", "8", true)
	f.Add("=forecast", "\tIndented", "\rQueued", true)
	f.Add("", "", "", false)
	f.Fuzz(func(t *testing.T, ref, title, estimate string, split bool) {
		if len(ref)+len(title)+len(estimate) > 2048 {
			t.Skip()
		}

		story := WireStory{ID: "story", Ref: ref, Title: title, Status: "done", Estimate: &estimate, Notes: title}
		if split {
			parent := "parent"
			story.ParentID = &parent
		}
		registry := session.NewRegistry()
		if err := registry.Register(Kind()); err != nil {
			t.Fatal(err)
		}
		rows, err := registry.CSVRows(t.Context(), session.Envelope{Kind: "poker", State: State{Stories: []WireStory{story}}})
		if err != nil {
			t.Fatal(err)
		}

		var data bytes.Buffer
		if err := csv.NewWriter(&data).WriteAll(rows); err != nil {
			t.Fatal(err)
		}
		decoded, err := csv.NewReader(&data).ReadAll()
		if err != nil {
			t.Fatal(err)
		}
		header := []string{"ticket", "story", "status", "estimate", "votes", "detail"}
		row := []string{exportedText(ref), exportedText(title), "done", exportedText(estimate), "0", ""}
		if split {
			header = append(header, "story_id", "parent_id", "planning_role", "content_revision", "split_revision", "removed", "is_remainder", "scope_revision", "accepted_scope_revision", "estimate_provenance", "estimate_review", "notes", "dependencies")
			row = append(row, "story", "parent", "", "0", "0", "false", "false", "0", "", "", "current", exportedText(title), "[]")
		}
		if len(decoded) != 2 || !slices.Equal(decoded[0], header) || !slices.Equal(decoded[1], row) {
			t.Fatalf("decoded %q, want header %q and row %q", decoded, header, row)
		}
	})
}

func exportedText(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		s = "'" + s
	}
	// encoding/csv decodes CRLF as LF, even inside a quoted field.
	return strings.ReplaceAll(s, "\r\n", "\n")
}
