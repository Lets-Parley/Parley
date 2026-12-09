package api

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// awaitEmote reads frames until an emote arrives, skipping envelopes.
func awaitEmote(t *testing.T, ws *websocket.Conn, wantUser, wantEmote, failMsg string) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		frame, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			break
		}
		emote, ok := frame["emote"].(map[string]any)
		if !ok {
			continue
		}
		if emote["userId"] != wantUser || emote["emote"] != wantEmote {
			t.Fatalf("emote frame = %v, want user %s emote %s", emote, wantUser, wantEmote)
		}
		return
	}
	t.Fatal(failMsg)
}

func TestASeatEmoteReachesTheRoomAndIsNotStored(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Emote Space")
	mel := userID(t, srv, member)

	facWS, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer facWS.Close()
	consumePresenceFrames(t, facWS)

	_, before := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if resp, body := doJSON(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("emote = %d (%v), want 204", resp.StatusCode, body)
	}
	awaitEmote(t, facWS, mel, "party", "the room never heard the emote")

	// Ephemeral: the room's state did not move.
	_, after := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if before["version"] != after["version"] {
		t.Fatalf("an emote bumped the session version: %v -> %v", before["version"], after["version"])
	}
	if _, stored := after["emote"]; stored {
		t.Fatal("the envelope carries an emote")
	}
}

func TestASeatEmoteReachesAnotherReplica(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	fac, member, id := setupSession(t, srvA, "Cross Replica Emote Space")
	mel := userID(t, srvA, member)

	waitReady(t, srvB, true, 10*time.Second)
	witness, _, err := dialWS(t, srvB, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)

	if resp, body := doJSON(t, srvA, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart"}`, member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("emote on A = %d (%v), want 204", resp.StatusCode, body)
	}
	awaitEmote(t, witness, mel, "heart", "an emote served by instance A never reached instance B")
}

func TestAnUnknownEmoteIsRejected(t *testing.T) {
	srv := testServer(t)
	_, member, id := setupSession(t, srv, "Unknown Emote Space")
	for _, body := range []string{`{"emote":"skull"}`, `{"emote":""}`, `{}`} {
		if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/emote", body, member); resp.StatusCode != http.StatusBadRequest {
			t.Fatalf("emote %s = %d, want 400", body, resp.StatusCode)
		}
	}
}

func TestSeatEmotesAreRateLimited(t *testing.T) {
	srv := testServer(t)
	_, member, id := setupSession(t, srv, "Emote Limit Space")
	path := "/api/sessions/" + id + "/emote"
	if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("first emote = %d, want 204", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member); resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("second emote = %d, want 429", resp.StatusCode)
	}
}

func TestEmoteLimiterWindow(t *testing.T) {
	var l emoteLimiter
	now := time.Unix(1000, 0)
	if !l.allow("s u", now) {
		t.Fatal("first emote refused")
	}
	if l.allow("s u", now.Add(emoteInterval-time.Millisecond)) {
		t.Fatal("emote inside the interval allowed")
	}
	if !l.allow("s other", now) {
		t.Fatal("another user's budget was shared")
	}
	if !l.allow("s u", now.Add(emoteInterval)) {
		t.Fatal("emote after the interval refused")
	}
}

// expectNoEmote fails if an emote frame arrives within the window.
func expectNoEmote(t *testing.T, ws *websocket.Conn, window time.Duration, why string) {
	t.Helper()
	deadline := time.Now().Add(window)
	for time.Now().Before(deadline) {
		frame, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			return
		}
		if e, has := frame["emote"]; has {
			t.Fatalf("%s: got emote frame %v", why, e)
		}
	}
}

func TestEmoteReceiverRevalidatesForeignNotifications(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	fac, member, id := setupSession(t, srvA, "Emote Receiver Space")
	mel := userID(t, srvA, member)

	waitReady(t, srvB, true, 10*time.Second)
	witness, _, err := dialWS(t, srvB, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)

	pool := testDBPool(t)
	notify := func(payload string) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), "select pg_notify($1, $2)", emoteChannel, payload); err != nil {
			t.Fatal(err)
		}
	}
	notify("other-instance " + id + " " + mel + " skull")
	notify("other-instance " + id + " " + mel)
	notify("other-instance " + id + " " + mel + " party extra")
	// Notifications arrive in order, and awaitEmote fails on the first emote
	// frame that is not this one, so a relayed malformed payload is caught.
	notify("other-instance " + id + " " + mel + " party")
	awaitEmote(t, witness, mel, "party", "a valid foreign emote never arrived")
}

func TestEmoteIntoAnEndedRoomIsRefused(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Emote Ended Space")
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close = %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, member); resp.StatusCode != http.StatusConflict {
		t.Fatalf("emote in an ended room = %d, want 409", resp.StatusCode)
	}
	expectNoEmote(t, ws, time.Second, "an ended room heard an emote")
}

func TestARefusedEmoteIsNotBroadcast(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Emote 429 Space")
	mel := userID(t, srv, member)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	path := "/api/sessions/" + id + "/emote"
	if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("first emote = %d", resp.StatusCode)
	}
	awaitEmote(t, ws, mel, "laugh", "the first emote never arrived")
	if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"heart"}`, member); resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("second emote = %d, want 429", resp.StatusCode)
	}
	expectNoEmote(t, ws, time.Second, "a rate-limited emote was broadcast")
}

func TestEmoteLimitIsPerRoom(t *testing.T) {
	srv := testServer(t)
	fac, member, id1 := setupSession(t, srv, "Emote Room Space")
	_, sp := doJSON(t, srv, "GET", "/api/sessions/"+id1, "", fac)
	slug, _ := sp["spaceSlug"].(string)
	if slug == "" {
		t.Fatal("envelope carries no space slug")
	}
	resp, sess := createSession(t, srv, slug, "poker", "Second room", fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d", resp.StatusCode)
	}
	for _, id := range []string{id1, sess["id"].(string)} {
		if r, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, member); r.StatusCode != http.StatusNoContent {
			t.Fatalf("emote in %s = %d, want 204", id, r.StatusCode)
		}
	}
}
