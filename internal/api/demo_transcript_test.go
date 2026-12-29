package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"os"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

type transcriptRoom struct {
	Version  float64        `json:"version"`
	Revealed bool           `json:"revealed"`
	Ended    bool           `json:"ended"`
	State    map[string]any `json:"state"`
}

// TestDemoTranscript plays the requests in the demo's transcript.json against
// the real handlers. web/src/demo/room.ts answers the same requests in the
// browser, and web/src/demo/room.test.ts plays the same file there. When a rule
// here changes on purpose, change the transcript and that room too.
func TestDemoTranscript(t *testing.T) {
	raw, err := os.ReadFile("../../web/src/demo/transcript.json")
	if err != nil {
		t.Fatal(err)
	}
	var transcript struct {
		About   string            `json:"about"`
		People  map[string]string `json:"people"`
		Stories []map[string]any  `json:"stories"`
		Always  struct {
			State map[string]any `json:"state"`
			Story map[string]any `json:"story"`
		} `json:"always"`
		Start transcriptRoom `json:"start"`
		Steps []struct {
			Name   string          `json:"name"`
			Actor  string          `json:"actor"`
			Method string          `json:"method"`
			Action string          `json:"action"`
			Body   json.RawMessage `json:"body"`
			Status int             `json:"status"`
			Error  string          `json:"error"`
			Room   *transcriptRoom `json:"room"`
		} `json:"steps"`
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&transcript); err != nil {
		t.Fatal(err)
	}
	// Steps cut by mistake would otherwise leave this test passing on less.
	if len(transcript.Steps) < 59 {
		t.Fatalf("the transcript has %d steps, want at least 59", len(transcript.Steps))
	}

	srv := testServer(t)
	const facilitator = "$you"
	cookies, ids := map[string]*http.Cookie{}, map[string]string{"$missing": "00000000-0000-4000-8000-000000000000"}
	for named, person := range transcript.People {
		cookies[named], ids[named] = signupWithID(t, srv, person)
	}
	_, space := createSpace(t, srv, "Demo", cookies[facilitator])
	passcode, _ := space["passcode"].(string)
	_, created := createSession(t, srv, space["slug"].(string), "poker", "Demo", cookies[facilitator])
	sessionID := created["id"].(string)
	path := "/api/sessions/" + sessionID
	for named, cookie := range cookies {
		if named == facilitator {
			continue
		}
		if resp := joinSpace(t, srv, space["slug"].(string), cookie, passcode); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("%s joining: %d", named, resp.StatusCode)
		}
	}
	for _, story := range transcript.Stories {
		body, err := json.Marshal(story)
		if err != nil {
			t.Fatal(err)
		}
		if resp := addStoryBody(t, srv, sessionID, string(body), cookies[facilitator]); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("adding %v: %d", story["ref"], resp.StatusCode)
		}
		ids[story["id"].(string)] = lastStory(t, srv, sessionID, cookies[facilitator])["id"].(string)
	}
	selectStory(t, srv, sessionID, ids[transcript.Stories[0]["id"].(string)], cookies[facilitator])
	// The transcript names people and stories; these swap the names for this run's
	// ids and back. They match whole JSON strings, so no name is found inside another.
	var forward, back []string
	for named, id := range ids {
		forward = append(forward, strconv.Quote(named), strconv.Quote(id))
		back = append(back, strconv.Quote(id), strconv.Quote(named))
	}
	toIDs, toNames := strings.NewReplacer(forward...), strings.NewReplacer(back...)

	// read returns the room as the transcript writes it, votes and voters sorted
	// because the server promises no order for either.
	var baseline float64
	read := func(t *testing.T) transcriptRoom {
		t.Helper()
		_, env := doJSON(t, srv, http.MethodGet, path, "", cookies[facilitator])
		text, err := json.Marshal(env["state"])
		if err != nil {
			t.Fatal(err)
		}
		room := transcriptRoom{Version: env["version"].(float64) - baseline, Revealed: env["revealed"].(bool), Ended: env["endedAt"] != nil}
		if err := json.Unmarshal([]byte(toNames.Replace(string(text))), &room.State); err != nil {
			t.Fatal(err)
		}
		for _, story := range room.State["stories"].([]any) {
			for _, key := range []string{"votedUserIds", "votes"} {
				if list, ok := story.(map[string]any)[key].([]any); ok {
					slices.SortFunc(list, func(a, b any) int { return strings.Compare(fmt.Sprint(a), fmt.Sprint(b)) })
				}
			}
		}
		return room
	}
	// whole fills an expected room in with the fields the transcript states once.
	whole := func(room transcriptRoom) transcriptRoom {
		state := maps.Clone(transcript.Always.State)
		maps.Copy(state, room.State)
		var stories []any
		for _, listed := range room.State["stories"].([]any) {
			story := maps.Clone(transcript.Always.Story)
			for _, added := range transcript.Stories {
				if added["id"] == listed.(map[string]any)["id"] {
					maps.Copy(story, added)
				}
			}
			maps.Copy(story, listed.(map[string]any))
			stories = append(stories, story)
		}
		state["stories"] = stories
		room.State = state
		return room
	}
	compare := func(t *testing.T, got, want transcriptRoom) {
		t.Helper()
		if !reflect.DeepEqual(got, want) {
			gotText, _ := json.MarshalIndent(got, "", "  ")
			wantText, _ := json.MarshalIndent(want, "", "  ")
			t.Fatalf("room = %s\nwant %s", gotText, wantText)
		}
	}

	baseline = read(t).Version
	want := whole(transcript.Start)
	compare(t, read(t), want)
	for _, step := range transcript.Steps {
		t.Run(step.Name, func(t *testing.T) {
			target := path
			if step.Action != "" {
				target += "/actions/" + step.Action
			}
			resp, reply := doJSON(t, srv, step.Method, target, toIDs.Replace(string(step.Body)), cookies[step.Actor])
			if message, _ := reply["error"].(string); resp.StatusCode != step.Status || message != step.Error {
				t.Fatalf("answer = %d %q, want %d %q", resp.StatusCode, message, step.Status, step.Error)
			}
			// A step that lists no room is one that must leave it alone.
			if step.Room != nil {
				want = whole(*step.Room)
			}
			compare(t, read(t), want)
		})
	}
}
