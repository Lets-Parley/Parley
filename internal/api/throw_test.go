package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// rawPost returns the status, headers and exact body bytes of a JSON POST/PUT.
func throwReq(t *testing.T, srv *httptest.Server, method, path, body string, cookie *http.Cookie) (int, http.Header, string) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.AddCookie(cookie)
	resp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	// Per response by nature, whatever the cause.
	resp.Header.Del("Date")
	resp.Header.Del("X-Request-Id")
	return resp.StatusCode, resp.Header, string(b)
}

// liveSeat holds a socket open for cookie in session id until the test ends:
// a throw comes from a live seat.
func liveSeat(t *testing.T, srv *httptest.Server, id string, cookie *http.Cookie) {
	t.Helper()
	ws, _, err := dialWS(t, srv, id, cookie, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	consumePresenceFrames(t, ws)
}

func TestAThrowReachesTheRoomWithItsTarget(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Space")
	liveSeat(t, srv, id, member)
	mel, facID := userID(t, srv, member), userID(t, srv, fac)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw = %d %s, want 204", code, body)
	}
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		frame, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			break
		}
		e, ok := frame["emote"].(map[string]any)
		if !ok {
			continue
		}
		if e["userId"] != mel || e["to"] != facID || e["emote"] != "heart" {
			t.Fatalf("throw frame = %v", e)
		}
		if id, _ := e["id"].(string); len(id) != 16 {
			t.Fatalf("throw frame id = %q, want 16 hex characters", id)
		}
		return
	}
	t.Fatal("the room never saw the throw")
}

func TestAThrowAtSomeoneNotHereIsOneIdentical404(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Absent Space")
	liveSeat(t, srv, id, member)
	facID := userID(t, srv, fac) // seated, but no socket: not present
	path := "/api/sessions/" + id + "/emote"
	var first string
	var firstHeader http.Header
	for _, to := range []string{facID, "00000000-0000-0000-0000-000000000000", "not-a-uuid", "'; drop table users; --"} {
		code, h, body := throwReq(t, srv, "POST", path, `{"emote":"heart","to":"`+to+`"}`, member)
		if code != http.StatusNotFound || body != notInRoom+"\n" {
			t.Fatalf("throw at %q = %d %q, want the one 404", to, code, body)
		}
		if first == "" {
			first, firstHeader = body, h
			continue
		}
		if body != first || len(h) != len(firstHeader) {
			t.Fatalf("404 for %q differs: %q %v vs %q %v", to, body, h, first, firstHeader)
		}
		for k := range firstHeader {
			if h.Get(k) != firstHeader.Get(k) {
				t.Fatalf("404 header %s differs for %q: %q vs %q", k, to, h.Get(k), firstHeader.Get(k))
			}
		}
	}
}

func TestOptingOutRefusesThrowsButNotSelfEmotes(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Optout Space")
	liveSeat(t, srv, id, member)
	facID := userID(t, srv, fac)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	if code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{"acceptsThrows":false}`, fac); code != http.StatusNoContent {
		t.Fatalf("throw-pref = %d %s", code, body)
	}
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", member)
	for _, p := range env["participants"].([]any) {
		person := p.(map[string]any)
		if want := person["userId"] != facID; person["acceptsThrows"] != want {
			t.Fatalf("participant %v acceptsThrows = %v, want %v", person["userId"], person["acceptsThrows"], want)
		}
	}
	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusForbidden || body != `{"error":"not taking throws"}`+"\n" {
		t.Fatalf("throw at an opted-out person = %d %s, want 403", code, body)
	}
	// The opt-out protects the receiver; the opted-out person may still emote and throw.
	if code, _, _ := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party"}`, fac); code != http.StatusNoContent {
		t.Fatalf("an opted-out person's self emote = %d, want 204", code)
	}
	if code, _, _ := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{"acceptsThrows":true}`, fac); code != http.StatusNoContent {
		t.Fatalf("opting back in = %d", code)
	}
	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw after opting back in = %d %s", code, body)
	}
}

func TestThrowPrefWritesOnlyTheCallersRow(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Own Row Space")
	attend(t, srv, id, testOrigin, member)
	facID := userID(t, srv, fac)
	// An id in the body is not a field the route reads.
	if code, _, _ := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{"acceptsThrows":false,"userId":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw-pref = %d", code)
	}
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	for _, p := range env["participants"].([]any) {
		person := p.(map[string]any)
		if person["userId"] == facID && person["acceptsThrows"] != true {
			t.Fatal("a member's throw-pref changed the facilitator's row")
		}
	}
	if code, _, _ := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{}`, member); code != http.StatusBadRequest {
		t.Fatalf("throw-pref without a value = %d, want 400", code)
	}
}

func TestALinkGuestCanThrowAndBeThrownAt(t *testing.T) {
	srv := testServerWith(t, testPool(t), Options{AllowedOrigin: testOrigin})
	fac, _, id := setupSession(t, srv, "Throw Guest Space")
	facID := userID(t, srv, fac)
	_, minted := mintLink(t, srv, id, fac)
	gus := redeemAs(t, srv, minted["token"].(string), "Gus")
	gusID := userID(t, srv, gus)
	for _, c := range []*http.Cookie{fac, gus} {
		ws, _, err := dialWS(t, srv, id, c, testOrigin)
		if err != nil {
			t.Fatal(err)
		}
		defer ws.Close()
		consumePresenceFrames(t, ws)
	}
	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party","to":"`+facID+`"}`, gus); code != http.StatusNoContent {
		t.Fatalf("guest throw = %d %s", code, body)
	}
	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party","to":"`+gusID+`"}`, fac); code != http.StatusNoContent {
		t.Fatalf("throw at a guest = %d %s", code, body)
	}
}

func TestAThrowIntoAnEndedRoomIsRefused(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Ended Space")
	facID := userID(t, srv, fac)
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close = %d", resp.StatusCode)
	}
	if code, _, _ := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party","to":"`+facID+`"}`, member); code != http.StatusConflict {
		t.Fatalf("throw in an ended room = %d, want 409", code)
	}
	if code, _, _ := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{"acceptsThrows":false}`, member); code != http.StatusConflict {
		t.Fatalf("throw-pref in an ended room = %d, want 409", code)
	}
}

func TestThrowsAtOnePersonHitTheTargetBucket(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Target Limit Space")
	liveSeat(t, srv, id, member)
	facID := userID(t, srv, fac)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)
	path := "/api/sessions/" + id + "/emote"
	body := `{"emote":"heart","to":"` + facID + `"}`
	for i := 0; i < 2; i++ {
		if code, _, b := throwReq(t, srv, "POST", path, body, member); code != http.StatusNoContent {
			t.Fatalf("throw %d = %d %s", i+1, code, b)
		}
	}
	code, h, b := throwReq(t, srv, "POST", path, body, member)
	if code != http.StatusTooManyRequests || !strings.Contains(b, `"limit":"pair"`) || h.Get("Retry-After") != "5" {
		t.Fatalf("third throw at one person = %d %s Retry-After %q, want 429 pair, 5", code, b, h.Get("Retry-After"))
	}
}

func TestAThrowAtAPresentSpectatorIsTheSame404(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Spectator Space")
	liveSeat(t, srv, id, member)
	facID := userID(t, srv, fac)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/spectator", `{"on":true}`, fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("spectator toggle: %d", resp.StatusCode)
	}
	path := "/api/sessions/" + id + "/emote"
	code, h, body := throwReq(t, srv, "POST", path, `{"emote":"heart","to":"`+facID+`"}`, member)
	_, wantH, want := throwReq(t, srv, "POST", path, `{"emote":"heart","to":"00000000-0000-0000-0000-000000000000"}`, member)
	if code != http.StatusNotFound || body != want || len(h) != len(wantH) {
		t.Fatalf("throw at a present spectator = %d %q %v, want %q %v", code, body, h, want, wantH)
	}
	for k := range wantH {
		if h.Get(k) != wantH.Get(k) {
			t.Fatalf("404 header %s differs: %q vs %q", k, h.Get(k), wantH.Get(k))
		}
	}
}

func TestAThrowAtYourselfIsASelfEmote(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "Throw Self To Space")
	facID := userID(t, srv, fac)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)
	if code, _, body := throwReq(t, srv, "PUT", "/api/sessions/"+id+"/throw-pref", `{"acceptsThrows":false}`, fac); code != http.StatusNoContent {
		t.Fatalf("throw-pref = %d %s", code, body)
	}
	// Opted out, and three in a row: a throw would be refused (403) or hit the
	// pair bucket (2) by the third; a self emote passes both.
	for i := 0; i < 2; i++ {
		if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"party","to":"`+facID+`"}`, fac); code != http.StatusNoContent {
			t.Fatalf("self emote %d with to = own id: %d %s, want 204", i, code, body)
		}
	}
}

func TestAThrowNeedsTheThrowersLiveSeatButASelfEmoteDoesNot(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Seatless Space")
	liveSeat(t, srv, id, fac)
	facID := userID(t, srv, fac)
	path := "/api/sessions/" + id + "/emote"
	// Seated, but no socket: not a live seat.
	if code, _, body := throwReq(t, srv, "POST", path, `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusForbidden || body != `{"error":"take a seat to throw"}`+"\n" {
		t.Fatalf("throw without a live seat = %d %q, want 403", code, body)
	}
	if code, _, body := throwReq(t, srv, "POST", path, `{"emote":"heart"}`, member); code != http.StatusNoContent {
		t.Fatalf("self emote without a live seat = %d %q, want 204", code, body)
	}
	liveSeat(t, srv, id, member)
	if code, _, body := throwReq(t, srv, "POST", path, `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw from a live seat = %d %q, want 204", code, body)
	}
}

func TestAThrowIntoARoomWithThrowsOffIsRefused(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throws Off Space")
	liveSeat(t, srv, id, member)
	liveSeat(t, srv, id, fac)
	facID := userID(t, srv, fac)
	path := "/api/sessions/" + id

	if code, _, body := throwReq(t, srv, "PUT", path+"/throws", `{"enabled":false}`, member); code != http.StatusForbidden {
		t.Fatalf("member switch = %d %s, want 403", code, body)
	}
	if code, _, body := throwReq(t, srv, "PUT", path+"/throws", `{"enabled":false}`, fac); code != http.StatusNoContent {
		t.Fatalf("switch off = %d %s, want 204", code, body)
	}
	if code, _, body := throwReq(t, srv, "POST", path+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusForbidden || !strings.Contains(body, "throws are off") {
		t.Fatalf("throw while off = %d %s, want 403", code, body)
	}
	if code, _, body := throwReq(t, srv, "POST", path+"/emote", `{"emote":"heart"}`, member); code != http.StatusNoContent {
		t.Fatalf("self emote while off = %d %s, want 204", code, body)
	}
	if code, _, body := throwReq(t, srv, "PUT", path+"/throws", `{"enabled":true}`, fac); code != http.StatusNoContent {
		t.Fatalf("switch on = %d %s, want 204", code, body)
	}
	if code, _, body := throwReq(t, srv, "POST", path+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw while on = %d %s, want 204", code, body)
	}
}

// Only the canonical spelling of an id names a person (#1346 review).
func TestANoncanonicalTargetIdIsTheSame404(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Throw Spelling Space")
	liveSeat(t, srv, id, member)
	liveSeat(t, srv, id, fac)
	facID := userID(t, srv, fac)
	for _, to := range []string{strings.ToUpper(facID), "{" + facID + "}"} {
		code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+to+`"}`, member)
		if code != http.StatusNotFound || body != notInRoom+"\n" {
			t.Fatalf("throw at %q = %d %s, want the shared 404", to, code, body)
		}
	}
	// No bucket was spent: the pair budget of two is still whole.
	for i := 0; i < 2; i++ {
		if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
			t.Fatalf("canonical throw %d = %d %s", i+1, code, body)
		}
	}
}
