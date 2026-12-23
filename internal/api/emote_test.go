package api

import (
	"context"
	"fmt"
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
	for i := 0; i < 3; i++ {
		if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("emote %d = %d, want 204", i+1, resp.StatusCode)
		}
	}
	resp, body := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member)
	if resp.StatusCode != http.StatusTooManyRequests || body["limit"] != "sender" {
		t.Fatalf("fourth emote = %d %v, want 429 from the sender bucket", resp.StatusCode, body)
	}
	if resp.Header.Get("Retry-After") != "2" {
		t.Fatalf("Retry-After = %q, want 2 (1.5s rounded up)", resp.Header.Get("Retry-After"))
	}
}

// allowed is limiter shorthand for a test: true when nothing refused.
func allowed(l *emoteLimiter, from, to string, at time.Time) bool {
	name, _ := l.allow("s", from, to, at)
	return name == ""
}

func TestEmoteSenderBucket(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	for i := 0; i < 3; i++ {
		if !allowed(&l, "u", "", t0) {
			t.Fatalf("self emote %d of the burst refused", i+1)
		}
	}
	if name, wait := l.allow("s", "u", "", t0); name != "sender" || wait != 1500*time.Millisecond {
		t.Fatalf("fourth = %q after %v, want sender after 1.5s", name, wait)
	}
	if !allowed(&l, "other", "", t0) {
		t.Fatal("another user's budget was shared")
	}
	if allowed(&l, "u", "", t0.Add(1499*time.Millisecond)) {
		t.Fatal("refilled before 1.5s")
	}
	if !allowed(&l, "u", "", t0.Add(1500*time.Millisecond)) {
		t.Fatal("not refilled after 1.5s")
	}
}

func TestEmotePairBucket(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	// Spaced past the sender bucket, so only the pair can refuse.
	if !allowed(&l, "a", "b", t0) || !allowed(&l, "a", "b", t0.Add(1500*time.Millisecond)) {
		t.Fatal("the pair's burst of 2 refused")
	}
	if name, _ := l.allow("s", "a", "b", t0.Add(3*time.Second)); name != "pair" {
		t.Fatalf("third throw at the same person = %q, want pair", name)
	}
	if !allowed(&l, "a", "c", t0.Add(3*time.Second)) {
		t.Fatal("a throw at someone else was refused by the pair bucket")
	}
}

func TestEmoteTargetBucket(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	for i, from := range []string{"a", "b", "c"} {
		if !allowed(&l, from, "t", t0) {
			t.Fatalf("throw %d at t refused", i+1)
		}
	}
	if name, wait := l.allow("s", "d", "t", t0); name != "target" || wait != 3*time.Second {
		t.Fatalf("a fourth sender at t = %q after %v, want target after 3s", name, wait)
	}
	// A refusal spends nothing: d's own sender bucket is still full.
	for i := 0; i < 3; i++ {
		if !allowed(&l, "d", "", t0) {
			t.Fatalf("d's self emote %d refused after a refused throw", i+1)
		}
	}
	if !allowed(&l, "e", "t", t0.Add(3*time.Second)) {
		t.Fatal("the target bucket did not refill after 3s")
	}
}

func TestEmoteRoomBucket(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	for i := 0; i < 30; i++ {
		if !allowed(&l, fmt.Sprint("u", i), "", t0) {
			t.Fatalf("emote %d of the room's burst refused", i+1)
		}
	}
	if name, wait := l.allow("s", "late", "", t0); name != "room" || wait != 100*time.Millisecond {
		t.Fatalf("31st emote in the room = %q after %v, want room after 100ms", name, wait)
	}
	if name, _ := l.allow("other room", "late", "", t0); name != "" {
		t.Fatalf("another room was refused by this room's bucket: %q", name)
	}
}

func TestEmoteBucketCapFailsClosedToTheRoom(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	l.allow("s", "seed", "", t0) // the first call sweeps; fill after it
	for i := len(l.maps[0]); i < emoteBucketCap; i++ {
		l.maps[0][fmt.Sprint("x", i)] = &bucket{tokens: 3, at: t0}
	}
	// A new sender beyond the cap gets no bucket of its own: the room limits it.
	for i := 0; i < 29; i++ {
		if !allowed(&l, "new", "", t0) {
			t.Fatalf("emote %d beyond the cap refused before the room ran out", i+1)
		}
	}
	if _, ok := l.maps[0]["s new"]; ok {
		t.Fatal("a key beyond the cap got its own bucket")
	}
	if name, _ := l.allow("s", "new", "", t0); name != "room" {
		t.Fatalf("beyond the cap = %q, want room", name)
	}
}

func TestEmoteSweepDropsIdleBuckets(t *testing.T) {
	var l emoteLimiter
	t0 := time.Unix(1000, 0)
	l.allow("s", "a", "b", t0)
	if len(l.maps[1]) != 1 {
		t.Fatalf("pair buckets = %d, want 1", len(l.maps[1]))
	}
	l.allow("s2", "c", "", t0.Add(emoteSweepEvery))
	if len(l.maps[1]) != 0 || len(l.maps[2]) != 0 {
		t.Fatalf("idle buckets survived the timed sweep: pair %d target %d", len(l.maps[1]), len(l.maps[2]))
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
	// Each malformed case breaks one rule, from a sender and with an
	// emote of its own, so a relayed one can never pass for the valid frame.
	fred := userID(t, srvA, fac)
	notify("other-instance " + id + " " + fred + " skull - abc on")
	notify("other-instance " + id + " " + fred + " laugh")
	notify("other-instance " + id + " " + fred + " heart - abc maybe")
	notify("other-instance " + id + " " + fred + " thinking - abc on extra")
	// Notifications arrive in order, and awaitEmote fails on the first emote
	// frame that is not this one, so a relayed malformed payload is caught.
	notify("other-instance " + id + " " + mel + " party - abc on")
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
	for i := 0; i < 3; i++ {
		if resp, _ := doJSON(t, srv, "POST", path, `{"emote":"laugh"}`, member); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("emote %d = %d", i+1, resp.StatusCode)
		}
		awaitEmote(t, ws, mel, "laugh", "an allowed emote never arrived")
	}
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

// emoteFrame reads frames until an emote arrives and returns it.
func emoteFrame(t *testing.T, ws *websocket.Conn) map[string]any {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		frame, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			break
		}
		if emote, ok := frame["emote"].(map[string]any); ok {
			return emote
		}
	}
	t.Fatal("no emote frame arrived")
	return nil
}

func TestAnEmoteFrameCarriesTheRoomsThrowsSwitch(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	fac, member, id := setupSession(t, srvA, "Emote Switch Space")
	waitReady(t, srvB, true, 10*time.Second)
	local, _, err := dialWS(t, srvA, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer local.Close()
	consumePresenceFrames(t, local)
	remote, _, err := dialWS(t, srvB, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer remote.Close()
	consumePresenceFrames(t, remote)

	for _, on := range []bool{false, true} {
		if code, _, body := throwReq(t, srvA, "PUT", "/api/sessions/"+id+"/throws", fmt.Sprintf(`{"enabled":%t}`, on), fac); code != http.StatusNoContent {
			t.Fatalf("switch to %t = %d (%s)", on, code, body)
		}
		if resp, body := doJSON(t, srvA, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, member); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("self emote = %d (%v)", resp.StatusCode, body)
		}
		for name, ws := range map[string]*websocket.Conn{"local": local, "remote": remote} {
			if got := emoteFrame(t, ws)["throwsOn"]; got != on {
				t.Errorf("%s frame with throws %t: throwsOn = %v", name, on, got)
			}
		}
	}
}

func TestAPreviousVersionsEmoteNoticeIsDeliveredAsThrowsOn(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	fac, member, id := setupSession(t, srvA, "Emote Old Payload Space")
	mel := userID(t, srvA, member)
	waitReady(t, srvB, true, 10*time.Second)
	witness, _, err := dialWS(t, srvB, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)
	// A replica on the previous version sends five fields, with no switch reading.
	if _, err := testDBPool(t).Exec(context.Background(), "select pg_notify($1, $2)", emoteChannel, "old-instance "+id+" "+mel+" party - old1"); err != nil {
		t.Fatal(err)
	}
	if got := emoteFrame(t, witness); got["id"] != "old1" || got["throwsOn"] != true {
		t.Fatalf("five-field notice = %v, want id old1 with throwsOn true", got)
	}
}
