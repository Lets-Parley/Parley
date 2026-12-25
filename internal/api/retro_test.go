package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/retro"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

func TestNativeRetro(t *testing.T) {
	srv := testServer(t)
	fac, id, guest := mintAndRedeemKind(t, srv, "Retro team", "core.retro")
	call := func(actor *http.Cookie, method, path, body string, want int) map[string]any {
		t.Helper()
		res, out := doJSON(t, srv, method, "/api/sessions/"+id+path, body, actor)
		if res.StatusCode != want {
			t.Fatalf("%s %s: got %d want %d %v", method, path, res.StatusCode, want, out)
		}
		return out
	}
	act := func(actor *http.Cookie, name, body string, want int) {
		t.Helper()
		call(actor, "POST", "/actions/"+name, body, want)
	}
	state := func(actor *http.Cookie) string {
		t.Helper()
		raw, err := json.Marshal(call(actor, "GET", "", "", 200)["state"])
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}
	act(guest, "add-card", `{"columnId":"went-well","text":"=release"}`, 204)
	act(fac, "edit-card", `{"cardId":"c1","text":"oops"}`, 403)
	act(guest, "reveal", "{}", 403)
	act(fac, "vote", `{"cardId":"c1","value":"up"}`, 204)
	act(fac, "vote", `{"cardId":"c1","value":"up"}`, 204)
	for _, reveal := range []bool{false, true, false} {
		if reveal {
			act(fac, "reveal", "{}", 204)
		} else {
			act(fac, "conceal", "{}", 204)
		}
		s := state(fac)
		if strings.Contains(s, "authorId") != reveal || !strings.Contains(s, `"up":1`) || strings.Contains(s, `"votes"`) {
			t.Fatalf("bad projection %s", s)
		}
		res, csv := fetchCSV(t, srv, id, fac)
		if res.StatusCode != 200 || strings.Contains(csv, "Gus") != reveal || !strings.Contains(csv, "'=release") {
			t.Fatalf("bad export %s", csv)
		}
	}
	act(fac, "add-action", `{"text":"secret commitment","owner":"Ada","sourceIds":["c1"]}`, 204)
	call(fac, "DELETE", "", "", 204)
	act(fac, "vote", `{"cardId":"c1"}`, 409)
	call(fac, "POST", "/reopen", "", 204)
	call(fac, "DELETE", "", "", 204)
	res, next := createSession(t, srv, "retro-team", "core.retro", "Next", fac)
	if res.StatusCode != 201 {
		t.Fatal(next)
	}
	previous := id
	id = next["id"].(string)
	_, link := mintLink(t, srv, id, fac)
	_, _, guest = redeem(t, srv, link["token"].(string), "Other")
	if s := state(guest); strings.Contains(s, "secret commitment") || strings.Contains(s, "fromLastRetro") {
		t.Fatal(s)
	}
	if s := state(fac); !strings.Contains(s, "secret commitment") || strings.Contains(s, "=release") {
		t.Fatal(s)
	}
	body := `{"actionId":"a2","status":"carry"}`
	act(guest, "set-follow-up", body, 403)
	act(fac, "set-follow-up", body, 204)
	act(fac, "set-follow-up", body, 204)
	before := call(fac, "GET", "", "", 200)["version"]
	res, _ = doJSON(t, srv, "DELETE", "/api/orgs/default/spaces/retro-team/sessions/"+previous, "", fac)
	if res.StatusCode != 204 || call(fac, "GET", "", "", 200)["version"] == before {
		t.Fatalf("deleting predecessor returned %d, expected live successor refresh", res.StatusCode)
	}
	call(fac, "DELETE", "", "", 204)
	if s := state(fac); strings.Count(s, "secret commitment") != 1 || !strings.Contains(s, `"status":"carry"`) {
		t.Fatal(s)
	}
}

func TestRetroRefusesConfidentialNoteAfterReveal(t *testing.T) {
	srv := testServer(t)
	fac, id, guest := mintAndRedeemKind(t, srv, "Retro confidence", retro.Name)
	act := func(actor *http.Cookie, name, body string, want int) map[string]any {
		t.Helper()
		res, out := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+name, body, actor)
		if res.StatusCode != want {
			t.Fatalf("%s %s: got %d want %d %v", name, body, res.StatusCode, want, out)
		}
		return out
	}
	room := func() (float64, string) {
		t.Helper()
		res, out := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
		if res.StatusCode != 200 {
			t.Fatalf("reading room: %d %v", res.StatusCode, out)
		}
		raw, err := json.Marshal(out["state"])
		if err != nil {
			t.Fatal(err)
		}
		return out["version"].(float64), string(raw)
	}
	act(guest, "add-card", `{"columnId":"puzzles","text":"before","authorsHidden":true}`, 204)
	act(fac, "reveal", "{}", 204)
	version, before := room()
	out := act(guest, "add-card", `{"columnId":"puzzles","text":"in confidence","authorsHidden":true}`, 409)
	if out["code"] != "authors_revealed" {
		t.Fatalf("refusal = %v, want code authors_revealed", out)
	}
	if v, after := room(); v != version || after != before {
		t.Fatalf("refused note changed version %v to %v and state\n%s\nto\n%s", version, v, before, after)
	}
	out = act(guest, "edit-card", `{"cardId":"c1","text":"reworded in confidence","authorsHidden":true}`, 409)
	if out["code"] != "authors_revealed" {
		t.Fatalf("edit refusal = %v, want code authors_revealed", out)
	}
	if v, after := room(); v != version || after != before {
		t.Fatalf("refused edit changed version %v to %v and state\n%s\nto\n%s", version, v, before, after)
	}
	act(fac, "edit-card", `{"cardId":"c1","text":"not mine","authorsHidden":true}`, 403)
	act(guest, "edit-card", `{"cardId":"c1","text":"before","authorsHidden":true}`, 204)
	act(guest, "edit-card", `{"cardId":"c1","text":"edit confirmed","authorsHidden":false}`, 204)
	act(guest, "edit-card", `{"cardId":"c1","text":"edit without flag"}`, 204)
	act(guest, "add-card", `{"columnId":"puzzles","text":"confirmed","authorsHidden":false}`, 204)
	act(guest, "add-card", `{"columnId":"puzzles","text":"no flag"}`, 204)
	act(fac, "conceal", "{}", 204)
	act(guest, "add-card", `{"columnId":"puzzles","text":"hidden again","authorsHidden":true}`, 204)
	act(guest, "edit-card", `{"cardId":"c1","text":"edit hidden again","authorsHidden":true}`, 204)
	_, after := room()
	for _, text := range []string{"edit hidden again", "confirmed", "no flag", "hidden again"} {
		if !strings.Contains(after, `"text":"`+text+`"`) {
			t.Errorf("missing %q in %s", text, after)
		}
	}
	if strings.Contains(after, "in confidence") {
		t.Errorf("saved the refused note: %s", after)
	}
}

// The note must be judged by the locked session row. A reveal already under way
// when the note arrives decides its fate once that reveal commits.
func TestRetroNoteWaitsForConcurrentReveal(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	fac, id, guest := mintAndRedeemKind(t, srv, "Retro race", retro.Name)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Frees the request before the server cleanup waits for it.
	defer tx.Rollback(context.Background())
	var holder int
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, "update sessions set revealed = true, version = version + 1 where id = $1", id); err != nil {
		t.Fatal(err)
	}

	type answer struct {
		status int
		code   string
		err    error
	}
	answers := make(chan answer, 1)
	go func() {
		req, err := http.NewRequestWithContext(ctx, "POST", srv.URL+"/api/sessions/"+id+"/actions/add-card",
			strings.NewReader(`{"columnId":"puzzles","text":"in confidence","authorsHidden":true}`))
		if err != nil {
			answers <- answer{err: err}
			return
		}
		req.Header.Set("Content-Type", "application/json")
		req.AddCookie(guest)
		res, err := srv.Client().Do(req)
		if err != nil {
			answers <- answer{err: err}
			return
		}
		defer res.Body.Close()
		var body struct{ Code string }
		_ = json.NewDecoder(res.Body).Decode(&body) // a 204 has no body
		answers <- answer{status: res.StatusCode, code: body.Code}
	}()

	for waiting := false; !waiting; {
		if err := pool.QueryRow(ctx,
			"select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid)))", holder).Scan(&waiting); err != nil {
			t.Fatalf("waiting for the note to block on the reveal: %v", err)
		}
		select {
		case got := <-answers:
			t.Fatalf("the note did not wait for the reveal: %+v", got)
		case <-time.After(10 * time.Millisecond):
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-answers; got.err != nil || got.status != 409 || got.code != "authors_revealed" {
		t.Errorf("note after the reveal committed: %+v, want 409 authors_revealed", got)
	}
	res, out := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	st, _ := out["state"].(map[string]any)
	cards, ok := st["cards"].([]any)
	if res.StatusCode != 200 || !ok || len(cards) != 0 || st["revealed"] != true {
		t.Errorf("board after the refusal: %d %v, want revealed with no cards", res.StatusCode, out["state"])
	}
}

func TestRetroSuccessorRefreshSurvivesDisconnect(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	fac, id, _ := mintAndRedeemKind(t, srv, "Retro refresh", retro.Name)
	sessions := store.Sessions{Pool: pool}
	prev, err := sessions.ByID(t.Context(), id)
	if err != nil {
		t.Fatal(err)
	}
	if err := sessions.SetEnded(t.Context(), id, prev.FacilitatorID, true); err != nil {
		t.Fatal(err)
	}
	res, next := createSession(t, srv, "retro-refresh", retro.Name, "Next", fac)
	if res.StatusCode != 201 {
		t.Fatal(next)
	}
	if err := sessions.SetEnded(t.Context(), id, prev.FacilitatorID, false); err != nil {
		t.Fatal(err)
	}

	ctx, disconnect := context.WithCancel(t.Context())
	defer disconnect()
	req := httptest.NewRequestWithContext(ctx, "POST", "/", strings.NewReader(`{"text":"new commitment"}`))
	w := httptest.NewRecorder()
	refreshed := false
	retro.Kind().Actions["add-action"].Do(w, req, session.ActionCtx{
		Session: prev, Pool: pool, UserID: prev.FacilitatorID,
		Broadcast: func(_ context.Context, room string) {
			if room == id {
				disconnect()
			} else if room == next["id"] {
				refreshed = true
			}
		},
	})
	if w.Code != 204 || !refreshed {
		t.Fatalf("edit returned %d, successor refreshed = %t", w.Code, refreshed)
	}
}
