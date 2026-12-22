package api

import (
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

func TestRetroAccessAfterHandoffAndRemoval(t *testing.T) {
	srv := testServer(t)
	fac, member, _ := setupSession(t, srv, "Retro access")
	_, room := createSession(t, srv, "retro-access", "core.retro", "Board", fac)
	id := room["id"].(string)
	base := "/api/sessions/" + id
	denied := func(c *http.Cookie) {
		t.Helper()
		for _, path := range []string{"", "/export.csv"} {
			if status, err := requestStatus(srv, "GET", base+path, "", c); err != nil || status != 404 {
				t.Fatalf("%s: %d %v", path, status, err)
			}
		}
		ws, resp, err := dialWS(t, srv, id, c, testOrigin)
		if ws != nil {
			ws.Close()
		}
		if err == nil || resp == nil || resp.StatusCode != 404 {
			t.Fatalf("socket admission: %v %v", resp, err)
		}
	}
	other := signup(t, srv, "Other")
	pool := testDBPool(t)
	org := newOrg(t, pool, "other")
	if tag, err := pool.Exec(t.Context(), "update org_members set org_id=$1 where user_id=$2", org, userID(t, srv, other)); err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("other org: %v %v", tag, err)
	}
	denied(other)
	mel := userID(t, srv, member)
	transfer := func(from, to *http.Cookie) {
		t.Helper()
		if resp, out := doJSON(t, srv, "POST", base+"/facilitator", `{"userId":"`+userID(t, srv, to)+`"}`, from); resp.StatusCode != 204 {
			t.Fatal(resp.StatusCode, out)
		}
		if status, err := requestStatus(srv, "POST", base+"/actions/reveal", "{}", from); err != nil || status != 403 {
			t.Fatalf("former facilitator reveal: %d %v", status, err)
		}
	}
	transfer(fac, member)
	transfer(member, fac)
	if status, err := requestStatus(srv, "DELETE", "/api/orgs/default/spaces/retro-access/members/"+mel, "", fac); err != nil || status != 204 {
		t.Fatalf("remove: %d %v", status, err)
	}
	denied(member)
}

func TestRetroSocketProjectionAcrossReplicas(t *testing.T) {
	srv := testServer(t)
	peer := secondInstance(t)
	waitReady(t, peer, true, 10*time.Second)
	fac, member, _ := setupSession(t, srv, "Retro socket")
	_, room := createSession(t, srv, "retro-socket", "core.retro", "Board", fac)
	id := room["id"].(string)
	_, link := mintLink(t, srv, id, fac)
	_, _, guest := redeem(t, srv, link["token"].(string), "Guest")
	act := func(actor *http.Cookie, verb, body string) {
		t.Helper()
		if resp, out := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+verb, body, actor); resp.StatusCode != 204 {
			t.Fatalf("%s: %d %v", verb, resp.StatusCode, out)
		}
	}
	act(member, "add-card", `{"columnId":"went-well","text":"private author"}`)
	act(fac, "add-card", `{"columnId":"went-well","text":"visible author"}`)
	act(fac, "vote", `{"cardId":"c1","value":"up"}`)
	memberID := userID(t, srv, member)
	facID := userID(t, srv, fac)
	connect := func(actor *http.Cookie) *websocket.Conn {
		t.Helper()
		ws, _, err := dialWS(t, peer, id, actor, testOrigin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		return ws
	}
	check := func(ws *websocket.Conn, guestView, revealed, initial bool) {
		t.Helper()
		deadline := time.Now().Add(8 * time.Second)
		for {
			env, ok := readEnvelope(t, ws, time.Until(deadline))
			if !ok {
				t.Fatalf("missing frame guest=%v revealed=%v", guestView, revealed)
			}
			state := env["state"].(map[string]any)
			cards := state["cards"].([]any)
			card := cards[0].(map[string]any)
			visible := cards[1].(map[string]any)
			if (visible["authorId"] == facID) != state["revealed"] || state["revealed"] == false && visible["authorId"] != nil {
				t.Fatalf("facilitator attribution guest=%v state=%v", guestView, state)
			}
			_, history := state["fromLastRetro"]
			_, votes := card["votes"]
			_, author := card["authorId"]
			_, name := card["authorName"]
			show := state["revealed"] == true && !guestView
			if history == guestView || votes || card["up"] != float64(1) || author != show || name != show || show && card["authorId"] != memberID {
				t.Fatalf("guest=%v unexpected state %v", guestView, state)
			}
			if initial && state["revealed"] != revealed {
				t.Fatalf("stale initial frame %v", state)
			}
			if state["revealed"] == revealed {
				return
			}
		}
	}
	ws, linkWS := connect(fac), connect(guest)
	// Consume the initial frames and attach broadcasts before testing fanout.
	for range 2 {
		check(ws, false, false, true)
		check(linkWS, true, false, true)
	}
	act(fac, "reveal", "{}")
	check(ws, false, true, false)
	check(linkWS, true, true, false)
	act(fac, "conceal", "{}")
	check(ws, false, false, false)
	check(linkWS, true, false, false)
	ws.Close()
	linkWS.Close()
	check(connect(fac), false, false, true)
	check(connect(guest), true, false, true)
}
