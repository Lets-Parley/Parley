package retro

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/retro/board"
	"github.com/lets-parley/parley/internal/session"
)

func TestCSVUsesProjectedRetro(t *testing.T) {
	b := board.New()
	now := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, step := range []struct{ action, body string }{
		{"add-card", `{"columnId":"puzzles","text":"first"}`},
		{"edit-card", `{"cardId":"c1","text":"=formula"}`},
		{"vote", `{"cardId":"c1","value":"down"}`},
		{"stamp", `{"cardId":"c1","kind":"thanks","x":0,"y":0}`},
		{"add-action", `{"text":"+task","sourceIds":["c1"]}`},
		{"set-owner", `{"actionId":"a3","owner":"@Sam"}`},
	} {
		if err := b.Apply(step.action, "user", json.RawMessage(step.body), now, nil); err != nil {
			t.Fatalf("%s: %v", step.action, err)
		}
	}
	env := session.Envelope{ID: "room", Title: "-title", EndedAt: &now}
	export := func(revealed bool) [][]string {
		t.Helper()
		b.Revealed = revealed
		env.Revealed = revealed
		st := b.Project(now, true, map[string]string{"user": "@Alice"}, []board.FollowUp{{ID: "a1", Text: "=prior", Owner: "+Bob"}})
		st.CreatedAt = now
		env.State = st
		rows, err := Kind().CSV(t.Context(), env)
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) != 4 {
			t.Fatalf("expected header and three items, got %v", rows)
		}
		for _, row := range rows {
			if len(row) != 21 {
				t.Fatalf("unexpected CSV width: %v", row)
			}
		}
		return rows
	}
	rows := export(false)
	if !slices.Equal(rows[1], []string{"room", "'-title", "2026-01-02", "2026-01-02T03:04:05Z", "0", "false", "note", "c1", "Puzzles", "", "", "'=formula", "true", "", "0", "1", "-1", "thanks", "", "", ""}) {
		t.Fatalf("concealed note: %v", rows[1])
	}
	if rows[2][6] != "action" || rows[2][11] != "'+task" || !slices.Equal(rows[2][18:], []string{"'@Sam", "open", "c1"}) {
		t.Fatalf("action: %v", rows[2])
	}
	if rows[3][6] != "follow-up" || rows[3][11] != "'=prior" || !slices.Equal(rows[3][18:], []string{"'+Bob", "open", ""}) {
		t.Fatalf("follow-up: %v", rows[3])
	}
	if rows := export(true); rows[1][13] != "'@Alice" {
		t.Fatalf("revealed note: %v", rows[1])
	}
}
