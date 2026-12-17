package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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
