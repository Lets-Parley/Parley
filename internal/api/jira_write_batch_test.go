package api

import (
	"encoding/json"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/plugin"
)

func TestJiraWriteBatchOverlapsAndStopsAtRateLimit(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	first := e.story(t, id, "ABC-1", "3", jiraSite)
	rate := e.story(t, id, "RBRATE-1", "3", jiraSite)
	later := e.story(t, id, "ABC-2", "3", jiraSite)

	put := make(chan string, 3)
	release := make(chan struct{})
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodPut {
			put <- key
			<-release
		}
	})
	body := writeBatch(writeItem(later, "ABC-2", "3"), writeItem(rate, "RBRATE-1", "3"), writeItem(first, "ABC-1", "3"))
	type response struct {
		code int
		raw  string
		err  error
	}
	done := make(chan response, 1)
	go func() {
		code, _, raw, err := e.writeRequest(id, ada, body)
		done <- response{code, raw, err}
	}()
	timer := time.NewTimer(4 * time.Second)
	defer timer.Stop()
	var started []string
	for len(started) < 2 {
		select {
		case key := <-put:
			started = append(started, key)
		case <-timer.C:
			close(release)
			<-done
			t.Fatalf("distinct issue writes did not overlap: %v", started)
		}
	}
	close(release)
	got := <-done
	slices.Sort(started)
	if !slices.Equal(started, []string{"ABC-1", "RBRATE-1"}) || len(put) != 0 {
		t.Fatalf("dispatched beyond the first room-ordered pair: first %v, later %v", started, jiraPuts())
	}
	if got.err != nil || got.code != http.StatusOK {
		t.Fatalf("write: %d %s %v", got.code, got.raw, got.err)
	}
	var answer writeAnswer
	if err := json.Unmarshal([]byte(got.raw), &answer); err != nil {
		t.Fatal(err)
	}
	out := answer.Results
	if len(out) != 3 || out[0].StoryID != first || out[0].Outcome != "written" ||
		out[1].StoryID != rate || out[1].Outcome != "try_again" || out[1].RetryAfter == nil ||
		out[2].StoryID != later || out[2].Outcome != "try_again" || out[2].RetryAfter == nil {
		t.Fatalf("ordered partial results: %s", got.raw)
	}
}

func TestJiraWriteBatchKeepsSameIssueInRoomOrder(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.writeRoom(t)
	first := e.story(t, id, "ABC-1", "3", jiraSite)
	second := e.story(t, id, "ABC-1", "5", jiraSite)
	_, got, raw := e.write(t, id, ada, writeBatch(writeItem(second, "ABC-1", "5"), writeItem(first, "ABC-1", "3")))
	if got[first].Outcome != "written" || got[second].Outcome != "conflict" || got[second].Current == nil || *got[second].Current != 3 || len(jiraPuts()) != 1 {
		t.Fatalf("same issue writes: %s, puts %v", raw, jiraPuts())
	}
}
