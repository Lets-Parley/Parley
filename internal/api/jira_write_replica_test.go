package api

import (
	"net/http"
	"sync"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/plugin"
)

func TestJiraWriteReplicasExcludeSameTargetBeforeBaseline(t *testing.T) {
	e := newJiraEnv(t)
	first, _, firstRoom := e.writeRoom(t)
	second, _, secondRoom := e.writeRoom(t)
	firstStory := e.story(t, firstRoom, "ABC-1", "3", jiraSite)
	sameStory := e.story(t, secondRoom, "ABC-1", "5", jiraSite)
	otherStory := e.story(t, secondRoom, "ABC-2", "5", jiraSite)
	replica := *e
	replica.srv = e.server(t)
	replica.srv.Client().Timeout = 5 * time.Second

	reading, release := make(chan struct{}), make(chan struct{})
	var firstRead sync.Once
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodGet && key == "ABC-1" {
			blocked := false
			firstRead.Do(func() {
				blocked = true
				close(reading)
			})
			if blocked {
				<-release
			}
		}
	})
	type response struct {
		item jiraWriteResult
		err  error
	}
	done := make(chan response, 1)
	go func() {
		defer close(done)
		_, got, _, err := e.writeRequest(firstRoom, first, writeBatch(writeItem(firstStory, "ABC-1", "3")))
		done <- response{got[firstStory], err}
	}()
	defer func() {
		for range done {
		}
	}()
	sameBatch := writeBatch(writeItem(sameStory, "ABC-1", "5"))
	func() {
		defer close(release)
		select {
		case <-reading:
		case r := <-done:
			t.Fatalf("first replica finished before reading Jira: %+v (%v)", r.item, r.err)
		case <-time.After(5 * time.Second):
			t.Fatal("first replica did not reach Jira")
		}
		before := e.jiraCalls()
		_, got, _ := replica.write(t, secondRoom, second, sameBatch)
		if r := got[sameStory]; r.Outcome != "try_again" || e.jiraCalls() != before {
			t.Fatalf("contended write reached Jira or did not defer: %+v", r)
		}
		_, got, _ = replica.write(t, secondRoom, second, writeBatch(writeItem(otherStory, "ABC-2", "5")))
		if r := got[otherStory]; r.Outcome != "written" {
			t.Fatalf("independent target could not proceed: %+v", r)
		}
	}()
	if r := <-done; r.err != nil || r.item.Outcome != "written" {
		t.Fatalf("first replica: %+v (%v)", r.item, r.err)
	}
	_, got, _ := replica.write(t, secondRoom, second, sameBatch)
	if r := got[sameStory]; r.Outcome != "conflict" || r.Current == nil || *r.Current != 3 || len(jiraPuts()) != 2 {
		t.Fatalf("retry did not read the first replica's write: %+v, puts %v", r, jiraPuts())
	}
}
