package board

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"
)

var start = time.Unix(100, 0)

func apply(t *testing.T, b *Board, action, user, body string, want error) {
	t.Helper()
	if err := b.Apply(action, user, json.RawMessage(body), start, nil); err != want {
		t.Fatalf("%s %s: got %v, want %v", action, body, err, want)
	}
}

func encode(t *testing.T, v any) string {
	t.Helper()
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func TestProjection(t *testing.T) {
	b := New()
	apply(t, b, "add-card", "alice", `{"columnId":"went-well","text":"  one\u0001 "}`, nil)
	apply(t, b, "add-card", "bob", `{"columnId":"went-well","text":"two"}`, nil)
	apply(t, b, "vote", "voter", `{"cardId":"c1"}`, nil)
	apply(t, b, "stamp", "presser", `{"cardId":"c1","kind":"thanks","x":0,"y":1}`, nil)
	apply(t, b, "timer", "host", `{"op":"start","durationMs":10000}`, nil)
	names := map[string]string{"alice": "Alice", "bob": "Bob"}
	hidden := encode(t, b.Project(start, true, names, nil))
	for _, s := range []string{"alice", "bob", "Alice", "Bob", "author", "voter", "presser", "endsAt", "nextId", "votes"} {
		if strings.Contains(hidden, s) {
			t.Fatalf("leaked %s in %s", s, hidden)
		}
	}
	apply(t, b, "reveal", "host", "{}", nil)
	if strings.Contains(encode(t, b), "revealed") {
		t.Fatal("persisted a second reveal flag")
	}
	member := b.Project(start, true, names, []FollowUp{{ID: "a1", Text: "prior"}})
	guest := encode(t, member.ForGuest(func(id string) bool { return id == "alice" }))
	if !strings.Contains(guest, "Alice") || strings.Contains(guest, "Bob") || strings.Contains(guest, "bob") || strings.Contains(guest, "fromLastRetro") {
		t.Fatal(guest)
	}
	if member.Cards[1].AuthorName != "Bob" || member.Cards[0].Up != 1 || member.Cards[0].Text != "one" || !strings.Contains(encode(t, member), "prior") {
		t.Fatal(member)
	}
	apply(t, b, "conceal", "host", "{}", nil)
	if strings.Contains(encode(t, b.Project(start, true, names, nil)), "author") {
		t.Fatal("authors still visible")
	}
}

func TestCardEditsAndStamps(t *testing.T) {
	b := New()
	apply(t, b, "add-card", "me", `{"columnId":"puzzles","text":"one"}`, nil)
	apply(t, b, "edit-card", "other", `{"cardId":"c1","text":"two"}`, ErrForbidden)
	apply(t, b, "delete-card", "other", `{"cardId":"c1"}`, ErrForbidden)
	apply(t, b, "edit-card", "me", `{"cardId":"c1","text":" one "}`, nil)
	if b.Cards[0].Edited {
		t.Fatal("same text marked edited")
	}
	apply(t, b, "edit-card", "me", `{"cardId":"c1","text":"two"}`, nil)
	if !b.Cards[0].Edited || b.Cards[0].Text != "two" {
		t.Fatal(b.Cards)
	}
	stamp := `{"cardId":"c1","kind":"p-chat","x":0.1235,"y":1,"rot":-20}`
	for range 3 {
		apply(t, b, "stamp", "me", stamp, nil)
	}
	apply(t, b, "stamp", "me", stamp, ErrConflict)
	apply(t, b, "move-stamp", "other", `{"stampId":"s2","x":1,"y":1}`, ErrForbidden)
	apply(t, b, "move-stamp", "me", `{"stampId":"s2","x":1,"y":1}`, nil)
	if b.Stamps[2].ID != "s2" || b.Stamps[0].X != 0.124 || b.Stamps[0].Rot != -12 {
		t.Fatal(b.Stamps)
	}
	apply(t, b, "moderate-stamp", "host", `{"stampId":"s2","remove":true}`, nil)
	apply(t, b, "remove-stamp", "me", `{"stampId":"s3"}`, nil)
	if len(b.Stamps) != 1 {
		t.Fatal(b.Stamps)
	}
	apply(t, b, "moderate-card", "host", `{"cardId":"c1"}`, nil)
	if len(b.Stamps)+len(b.Cards) != 0 {
		t.Fatal(b)
	}
}

func TestVoteOrderAndMoves(t *testing.T) {
	b := New()
	for _, col := range []string{"puzzles", "went-well", "puzzles", "puzzles"} {
		apply(t, b, "add-card", "me", `{"columnId":"`+col+`","text":"item"}`, nil)
	}
	apply(t, b, "group-cards", "me", `{"cardIds":["c3","c4","c3"]}`, nil)
	apply(t, b, "vote", "me", `{"cardId":"c4","value":null}`, ErrInvalid)
	for _, value := range []string{"down", "none", "up", "up"} {
		apply(t, b, "vote", "me", `{"cardId":"c4","value":"`+value+`"}`, nil)
	}
	apply(t, b, "order-by-votes", "host", `{"columnId":"puzzles"}`, nil)
	for i, id := range []string{"c4", "c2", "c3", "c1"} {
		if b.Cards[i].ID != id {
			t.Fatal(b.Cards)
		}
	}
	apply(t, b, "move-group", "me", `{"groupId":"g5","columnId":"went-well","beforeId":"c2"}`, nil)
	apply(t, b, "move-card", "me", `{"cardId":"c4","beforeId":"c2"}`, nil)
	if b.Cards[1].ID != "c4" || b.Cards[1].GroupID != "g5" || b.Cards[1].ColumnID != "went-well" {
		t.Fatal(b.Cards)
	}
	apply(t, b, "move-card", "me", `{"cardId":"c4","groupId":null}`, nil)
	apply(t, b, "delete-card", "me", `{"cardId":"c3"}`, nil)
	if len(b.Groups) != 0 || b.Cards[2].GroupID != "" {
		t.Fatal(b)
	}
}

func TestTimer(t *testing.T) {
	b := New()
	apply(t, b, "timer", "host", `{"op":"pause"}`, ErrConflict)
	apply(t, b, "timer", "host", `{"op":"start","durationMs":9999}`, ErrInvalid)
	apply(t, b, "timer", "host", `{"op":"start","durationMs":10000}`, nil)
	later := start.Add(time.Minute)
	if b.Project(later, false, nil, nil).Timer.RemainingMS != 0 {
		t.Fatal("timer did not expire")
	}
	for _, op := range []string{"add", "pause", "resume"} {
		if err := b.Apply("timer", "host", json.RawMessage(`{"op":"`+op+`"}`), later, nil); err != nil {
			t.Fatal(err)
		}
	}
	if timer := b.Project(later.Add(time.Second), false, nil, nil).Timer; timer.Rev != 4 || timer.RemainingMS != 59000 {
		t.Fatal(timer)
	}
	apply(t, b, "set-stage", "host", `{"stage":2.5}`, ErrInvalid)
	apply(t, b, "set-stage", "host", `{"stage":3}`, nil)
	if b.Timer != nil || b.Stage != 3 || b.TimerRev != 5 {
		t.Fatal(b)
	}
}

func TestActionsAndFollowUps(t *testing.T) {
	b := New()
	apply(t, b, "add-card", "me", `{"columnId":"puzzles","text":"one"}`, nil)
	apply(t, b, "add-action", "me", `{"text":"ship","sourceIds":["c1","c1","c3"]}`, nil)
	if len(b.ActionItems[0].SourceIDs) != 1 {
		t.Fatal(b)
	}
	apply(t, b, "link-action", "me", `{"actionId":"a2","sourceId":"c1","linked":false}`, nil)
	apply(t, b, "set-owner", "me", `{"actionId":"a2","owner":"00000000-1111-2222-3333-444444444444"}`, ErrInvalid)
	apply(t, b, "set-owner", "me", `{"actionId":"a2","owner":"Sam"}`, nil)
	apply(t, b, "set-action-done", "me", `{"actionId":"a2","done":"true"}`, ErrInvalid)
	next := New()
	carry := json.RawMessage(`{"actionId":"a2","status":"carry"}`)
	if err := next.Apply("set-follow-up", "me", carry, start, nil); err != ErrNotFound {
		t.Fatal(err)
	}
	if err := next.Apply("set-follow-up", "me", carry, start, b.Open("prior")); err != nil {
		t.Fatal(err)
	}
	if err := next.Apply("set-follow-up", "me", carry, start, nil); err != nil {
		t.Fatal(err)
	}
	apply(t, b, "set-action-done", "me", `{"actionId":"a2","done":true}`, nil)
	if len(b.Open("prior")) != 0 {
		t.Fatal("completed action offered")
	}
	apply(t, b, "delete-action", "me", `{"actionId":"a2"}`, nil)
	open := next.Open("next")
	if len(open) != 1 || open[0].Origin.Session != "prior" || open[0].Owner != "Sam" || open[0].ID != "a1" {
		t.Fatal(open)
	}
	if strings.Contains(encode(t, next.Project(start, true, nil, nil)), "prior") {
		t.Fatal("origin leaked")
	}
	apply(t, next, "set-follow-up", "me", `{"actionId":"a2","status":"done"}`, nil)
	if len(next.Open("next")) != 0 {
		t.Fatal(next)
	}
}

func TestBoardLimits(t *testing.T) {
	b := New()
	const note = `{"columnId":"puzzles","text":"idea"}`
	for person := range 4 {
		user := fmt.Sprint(person)
		for range 30 {
			apply(t, b, "add-card", user, note, nil)
		}
		apply(t, b, "add-card", user, note, ErrConflict)
	}
	apply(t, b, "add-card", "fifth", note, ErrConflict)

	for i := range 40 {
		apply(t, b, "group-cards", "me", fmt.Sprintf(`{"cardIds":["c%d","c%d"]}`, 2*i+1, 2*i+2), nil)
	}
	apply(t, b, "group-cards", "me", `{"cardIds":["c81","c82"]}`, ErrConflict)
	apply(t, b, "group-cards", "me", `{"cardIds":["c1","c2"]}`, nil)
	if len(b.Groups) != 40 {
		t.Fatal("regrouping left an empty group")
	}

	for voter := range 10 {
		for i := range 100 {
			apply(t, b, "vote", fmt.Sprint(voter), fmt.Sprintf(`{"cardId":"c%d"}`, i+1), nil)
		}
	}
	apply(t, b, "vote", "extra", `{"cardId":"c1"}`, ErrConflict)
	apply(t, b, "vote", "0", `{"cardId":"c1","value":"down"}`, nil)
	if card := b.Project(start, false, nil, nil).Cards[0]; card.Up != 9 || card.Down != 1 {
		t.Fatal(card)
	}
	apply(t, b, "vote", "0", `{"cardId":"c1","value":"none"}`, nil)
	apply(t, b, "vote", "extra", `{"cardId":"c1"}`, nil)

	for range 30 {
		apply(t, b, "add-action", "me", `{"text":"fix"}`, nil)
	}
	apply(t, b, "add-action", "me", `{"text":"fix"}`, ErrConflict)
	a := b.ActionItems[0]
	for i := range 12 {
		apply(t, b, "link-action", "me", fmt.Sprintf(`{"actionId":"%s","sourceId":"c%d","linked":true}`, a.ID, i+1), nil)
	}
	apply(t, b, "link-action", "me", fmt.Sprintf(`{"actionId":"%s","sourceId":"c13","linked":true}`, a.ID), ErrConflict)
	apply(t, b, "delete-card", "0", `{"cardId":"c1"}`, nil)
	if len(b.ActionItems[0].SourceIDs) != 11 {
		t.Fatal("deleted note still linked")
	}
}

func TestTextAndTypeValidation(t *testing.T) {
	b := New()
	limit := strings.Repeat("🍏", 250)
	apply(t, b, "add-card", "me", `{"columnId":"puzzles","text":"`+limit+`a"}`, ErrInvalid)
	apply(t, b, "add-card", "me", `{"columnId":"puzzles","text":"`+limit+`"}`, nil)
	apply(t, b, "add-action", "me", `{"text":"work","owner":"`+strings.Repeat("x", 65)+`"}`, ErrInvalid)
	for _, tc := range []struct {
		action, body string
		err          error
	}{
		{"edit-card", `{"cardId":"c1","text":"   \u0001 "}`, ErrInvalid},
		{"edit-card", `{"cardId":"c1","text":false}`, ErrInvalid},
		{"move-card", `{"cardId":"c1","columnId":null}`, ErrNotFound},
		{"vote", `{"cardId":["c1"]}`, ErrInvalid},
		{"vote", `{"cardId":"c1","value":["up"]}`, ErrInvalid},
		{"stamp", `{"cardId":"c1","kind":["thanks"],"x":0,"y":1}`, ErrInvalid},
		{"stamp", `{"cardId":"c1","kind":"me-too","x":"0","y":1}`, ErrInvalid},
		{"set-stage", `{"stage":"2"}`, ErrInvalid},
		{"timer", `{"op":"start","durationMs":10800001}`, ErrInvalid},
	} {
		before := encode(t, b)
		apply(t, b, tc.action, "me", tc.body, tc.err)
		if encode(t, b) != before {
			t.Fatalf("refused %s changed the board", tc.action)
		}
	}
}

func TestCarryLimitAndOrigin(t *testing.T) {
	b := New()
	for i := range 60 {
		status := "done"
		if i < 30 {
			status = "carry"
		}
		id := fmt.Sprintf("a%d", i+1)
		body := json.RawMessage(fmt.Sprintf(`{"actionId":"%s","status":"%s"}`, id, status))
		offered := []FollowUp{{ID: id, Text: "work", Origin: Origin{"original", id}}}
		if err := b.Apply("set-follow-up", "me", body, start, offered); err != nil {
			t.Fatal(err)
		}
	}
	apply(t, b, "set-follow-up", "me", `{"actionId":"a31","status":"carry"}`, ErrConflict)
	apply(t, b, "set-follow-up", "me", `{"actionId":"a1","status":"done"}`, nil)
	apply(t, b, "set-follow-up", "me", `{"actionId":"a31","status":"carry"}`, nil)
	apply(t, b, "set-follow-up", "me", `{"actionId":"a61","status":"done"}`, ErrConflict)
	apply(t, b, "add-action", "me", `{"text":"local"}`, nil)
	offers := b.Open("second")
	if len(offers) != 31 || offers[29].Origin.Session != "original" || offers[30].Origin.Session != "second" {
		t.Fatal(offers)
	}
}

func TestUnpairedSurrogates(t *testing.T) {
	b := New()
	apply(t, b, "add-action", "me", `{"text":"a\ud83d\ude00\ud800b\\ud800\ufffd\udfff"}`, nil)
	if got := b.ActionItems[0].Text; got != `a😀b\ud800�` {
		t.Fatalf("got %q", got)
	}
}
