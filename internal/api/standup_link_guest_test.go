package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// standupLinkGuest mints a signed link for the room and redeems it under the
// given name, returning the guest's cookie and user id.
func standupLinkGuest(t *testing.T, srv *httptest.Server, sessionID, name string, fac *http.Cookie) (*http.Cookie, string) {
	t.Helper()
	resp, minted := mintLink(t, srv, sessionID, fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: got %d (%v)", resp.StatusCode, minted)
	}
	token, _ := minted["token"].(string)
	if token == "" {
		t.Fatalf("mint returned no token: %v", minted)
	}
	r, body, guest := redeem(t, srv, token, name)
	if r.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem: got %d (%v)", r.StatusCode, body)
	}
	return guest, body["me"].(map[string]any)["id"].(string)
}

// A link guest redeemed into a standup holds no members row, so a roster built
// from members alone leaves it able to write an update that nobody ever calls
// on. It takes a turn like anybody else in the room — and still may not run
// the round: start and skip stay facilitator-only, and next is refused
// until the turn is its own (TestStandupLinkGuestEndsOwnTurn).
func TestStandupLinkGuestTakesATurn(t *testing.T) {
	srv := testServer(t)
	cookies, ids, id := standupSpace(t, srv, "Guest Standup Space", "Amy", "Ben")
	fac, member := cookies[0], cookies[1]
	guest, guestID := standupLinkGuest(t, srv, id, "Gus", fac)

	defer closeAll(connectAll(t, srv, id, fac, member, guest))()

	// Running the round is the facilitator's alone, before and after start.
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/start", "", guest); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("guest start: got %d, want 403", resp.StatusCode)
	}
	for _, action := range []string{"next", "skip"} {
		if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+action, "", guest); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("guest %s before start: got %d, want 403", action, resp.StatusCode)
		}
	}
	if resp, _ := doJSON(t, srv, "PUT", "/api/sessions/"+id+"/actions/standup",
		`{"yesterday":"read the docs","today":"speak up","blockers":""}`, guest); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("guest update: got %d, want 204", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/start", "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("start: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/start", "", guest); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("guest start after start: got %d, want 403", resp.StatusCode)
	}
	for _, action := range []string{"next", "skip"} {
		if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+action, "", guest); resp.StatusCode != http.StatusForbidden {
			t.Fatalf("guest %s after start: got %d, want 403", action, resp.StatusCode)
		}
	}

	// The guest's own update survived the roster insert rather than being
	// overwritten by it, and the guest speaks in roster order like anybody
	// else: Amy, Ben, Gus.
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", guest)
	// The round the guest is now part of still reaches it through the guest
	// redaction: the space slug is stripped, the roster is trimmed to the room,
	// and the standup state — which is not space data — arrives whole.
	if env["spaceSlug"] != "" {
		t.Errorf("the guest was shown the space slug: %v", env["spaceSlug"])
	}
	if len(standupState(env)["entries"].([]any)) != 3 {
		t.Errorf("the guest sees %v entries, want the whole round", standupState(env)["entries"])
	}
	for _, e := range standupState(env)["entries"].([]any) {
		entry := e.(map[string]any)
		if entry["userId"] == guestID && entry["today"] != "speak up" {
			t.Errorf("the guest's update was lost by start: %v", entry)
		}
	}
	assertRosterOrder(t, srv, id, fac, ids[0], ids[1], guestID)
}

// advance()'s "next entry after the current speaker's position" query never
// re-checks the current speaker's own liveness, so TestStandupRoundOutlives-
// ARevokedTurnHolder — which revokes the guest while it already holds the
// turn — cannot see a regression in how a *future* turn holder is handled.
// "Zed" sorts after both members, so its turn has not come up yet when the
// link is revoked: nothing is swept, and the round must still reach it.
func TestStandupRoundOutlivesARevokedFutureTurnHolder(t *testing.T) {
	srv := testServer(t)
	cookies, ids, id := standupSpace(t, srv, "Revoked Future Turn Space", "Amy", "Ben")
	fac, member := cookies[0], cookies[1]
	resp, minted := mintLink(t, srv, id, fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: got %d (%v)", resp.StatusCode, minted)
	}
	linkID := minted["id"].(string)
	r, body, guest := redeem(t, srv, minted["token"].(string), "Zed")
	if r.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem: got %d (%v)", r.StatusCode, body)
	}
	guestID := body["me"].(map[string]any)["id"].(string)

	defer closeAll(connectAll(t, srv, id, fac, member, guest))()
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/start", "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("start: %d", resp.StatusCode)
	}
	// Revoke before the guest has ever held the turn.
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke: %d", resp.StatusCode)
	}
	got := speakingOrder(t, srv, id, fac)
	want := []string{ids[0], ids[1], guestID}
	if len(got) != len(want) {
		t.Fatalf("the round skipped the revoked-but-unspoken guest: speaking order = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("speaking order = %v, want %v", got, want)
		}
	}
}

// rosterUsers' guest half is keyed on session_id — the only thing standing
// between one guest link and every standup roster in the space (D2). The HTTP
// surface independently pins a link guest to its one session
// (requireSessionMember), so this reaches past it and inserts session B's
// standup_entries row for session A's guest directly, the way a bug in an
// earlier step (or a future insert path that forgets the connected-presence
// gate) could leave it. What must not happen, regardless of how that row got
// there, is rosterUsers treating it as eligible to speak in session B.
func TestStandupRosterExcludesAGuestFromAnotherSession(t *testing.T) {
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: "http://example.test"})

	cookiesA, _, sessionA := standupSpace(t, srv, "Guest Home Space", "Amy", "Ben")
	facA := cookiesA[0]
	_, guestID := standupLinkGuest(t, srv, sessionA, "Gus", facA)

	cookiesB, idsB, sessionB := standupSpace(t, srv, "Other Standup Space", "Cid", "Deb")
	facB, memberB := cookiesB[0], cookiesB[1]

	// Plant session A's guest directly into session B's roster, as if the
	// scoping predicate had already failed once.
	if _, err := pool.Exec(context.Background(), `
		insert into standup_entries (session_id, user_id, yesterday, position)
		values ($1, $2, '', 1)`, sessionB, guestID); err != nil {
		t.Fatalf("plant guest entry: %v", err)
	}

	defer closeAll(connectAll(t, srv, sessionB, facB, memberB))()
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+sessionB+"/actions/start", "", facB); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("start: %d", resp.StatusCode)
	}
	got := speakingOrder(t, srv, sessionB, facB)
	want := []string{idsB[0], idsB[1]}
	if len(got) != len(want) {
		t.Fatalf("session B's speaking order = %v, want %v (no session A guest)", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("session B's speaking order = %v, want %v", got, want)
		}
	}
	for _, u := range got {
		if u == guestID {
			t.Fatalf("session A's guest spoke in session B: %v", got)
		}
	}
}

// A link that expires or is revoked while its guest holds the turn must not
// strand the round on a speaker who can never speak. Nothing is swept — the
// guest keeps its slot and its written update, exactly as D5 says — and the
// facilitator advances past it with next, the same key that moves the round
// along for anybody who has gone quiet.
func TestStandupRoundOutlivesARevokedTurnHolder(t *testing.T) {
	srv := testServer(t)
	cookies, ids, id := standupSpace(t, srv, "Revoked Turn Space", "Bea", "Cal")
	fac, member := cookies[0], cookies[1]
	resp, minted := mintLink(t, srv, id, fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: got %d (%v)", resp.StatusCode, minted)
	}
	linkID := minted["id"].(string)
	r, body, guest := redeem(t, srv, minted["token"].(string), "Abe")
	if r.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem: got %d (%v)", r.StatusCode, body)
	}
	guestID := body["me"].(map[string]any)["id"].(string)

	defer closeAll(connectAll(t, srv, id, fac, member, guest))()
	if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/start", "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("start: %d", resp.StatusCode)
	}
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if standupState(env)["currentSpeakerId"] != guestID {
		t.Fatalf("the guest sorts first by name and should hold the turn: %v", standupState(env)["currentSpeakerId"])
	}

	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke: %d", resp.StatusCode)
	}
	got := speakingOrder(t, srv, id, fac)
	want := []string{guestID, ids[0], ids[1]}
	if len(got) != len(want) {
		t.Fatalf("the round stalled on the revoked guest: speaking order = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("speaking order = %v, want %v", got, want)
		}
	}
}

// The speaker may end their own turn; nobody but the facilitator moves anyone
// else's. Order is Amy, Ben, Cal (roster order), and Amy facilitates.
func TestStandupSpeakerEndsOwnTurn(t *testing.T) {
	srv := testServer(t)
	cookies, ids, id := standupSpace(t, srv, "Own Turn Space", "Amy", "Ben", "Cal")
	fac, ben, cal := cookies[0], cookies[1], cookies[2]
	defer closeAll(connectAll(t, srv, id, fac, ben, cal))()

	post := func(action string, c *http.Cookie, want int) {
		t.Helper()
		if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+action, "", c); resp.StatusCode != want {
			t.Fatalf("%s: got %d, want %d", action, resp.StatusCode, want)
		}
	}
	speaker := func() any {
		t.Helper()
		_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
		return standupState(env)["currentSpeakerId"]
	}

	post("start", fac, http.StatusNoContent)
	post("next", ben, http.StatusForbidden) // Amy's turn, not Ben's
	if _, out := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/next", "", ben); out["error"] != "only the current speaker or the facilitator can do that" {
		t.Fatalf("403 body: %v", out)
	}
	post("skip", ben, http.StatusForbidden)
	post("next", fac, http.StatusNoContent) // Amy ends her own turn
	if got := speaker(); got != ids[1] {
		t.Fatalf("speaker after Amy: %v, want Ben %s", got, ids[1])
	}
	post("next", cal, http.StatusForbidden) // Ben's turn, not Cal's
	post("skip", ben, http.StatusForbidden) // skip stays the facilitator's, own turn included
	post("next", ben, http.StatusNoContent) // Ben: Done
	if got := speaker(); got != ids[2] {
		t.Fatalf("speaker after Ben: %v, want Cal %s", got, ids[2])
	}
	post("next", ben, http.StatusForbidden) // a second Done must not end Cal's turn
	if got := speaker(); got != ids[2] {
		t.Fatalf("Ben's second Done moved the turn: %v", got)
	}
	post("skip", fac, http.StatusNoContent) // the facilitator skips someone else
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if env["phase"] != "done" {
		t.Fatalf("phase after skipping the last speaker: %v", env["phase"])
	}
}

// A link guest speaks in the round like anybody else, so it may end its own
// turn: a participate action. It may not skip, nor end a member's turn.
func TestStandupLinkGuestEndsOwnTurn(t *testing.T) {
	srv := testServer(t)
	cookies, _, id := standupSpace(t, srv, "Guest Own Turn Space", "Amy", "Ben")
	fac, ben := cookies[0], cookies[1]
	guest, guestID := standupLinkGuest(t, srv, id, "Gus", fac)
	defer closeAll(connectAll(t, srv, id, fac, ben, guest))()

	post := func(action string, c *http.Cookie, want int) {
		t.Helper()
		if resp, _ := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+action, "", c); resp.StatusCode != want {
			t.Fatalf("%s: got %d, want %d", action, resp.StatusCode, want)
		}
	}
	post("start", fac, http.StatusNoContent)
	post("next", guest, http.StatusForbidden) // Amy's turn
	post("next", fac, http.StatusNoContent)
	post("next", guest, http.StatusForbidden) // Ben's turn
	post("next", ben, http.StatusNoContent)
	_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if got := standupState(env)["currentSpeakerId"]; got != guestID {
		t.Fatalf("speaker: %v, want Gus %s", got, guestID)
	}
	post("skip", guest, http.StatusForbidden)
	post("next", guest, http.StatusNoContent)
	_, env = doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	if env["phase"] != "done" {
		t.Fatalf("phase after Gus's Done: %v", env["phase"])
	}
}

// next and skip may name the speaker whose turn they end. Two calls naming the
// same speaker move the round on once: the second is 409, not a skipped turn.
// Order is Amy, Ben, Cal, and Amy facilitates.
func TestStandupNextExpectedSpeaker(t *testing.T) {
	srv := testServer(t)
	cookies, ids, id := standupSpace(t, srv, "Expected Speaker Space", "Amy", "Ben", "Cal")
	fac, ben := cookies[0], cookies[1]
	defer closeAll(connectAll(t, srv, id, fac, ben, cookies[2]))()

	path := "/api/sessions/" + id + "/actions/"
	speaker := func() any {
		t.Helper()
		_, env := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
		return standupState(env)["currentSpeakerId"]
	}
	if resp, _ := doJSON(t, srv, "POST", path+"start", "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("start: %d", resp.StatusCode)
	}
	amy := `{"expectedSpeakerId":"` + ids[0] + `"}`
	if resp, _ := doJSON(t, srv, "POST", path+"next", amy, fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("first next: %d", resp.StatusCode)
	}
	if resp, out := doJSON(t, srv, "POST", path+"next", amy, fac); resp.StatusCode != http.StatusConflict || out["error"] != "the turn has already moved on" {
		t.Fatalf("second next for Amy: %d %v", resp.StatusCode, out)
	}
	if resp, _ := doJSON(t, srv, "POST", path+"skip", amy, fac); resp.StatusCode != http.StatusConflict {
		t.Fatalf("skip for Amy: %d", resp.StatusCode)
	}
	if got := speaker(); got != ids[1] {
		t.Fatalf("speaker: %v, want Ben %s", got, ids[1])
	}

	// Ben's Done and the facilitator's Next for Ben race on the row lock.
	benBody := `{"expectedSpeakerId":"` + ids[1] + `"}`
	codes := make(chan int, 2)
	var wg sync.WaitGroup
	for _, c := range []*http.Cookie{ben, fac} {
		wg.Add(1)
		go func(c *http.Cookie) {
			defer wg.Done()
			resp, _ := doJSON(t, srv, "POST", path+"next", benBody, c)
			codes <- resp.StatusCode
		}(c)
	}
	wg.Wait()
	close(codes)
	got := map[int]int{}
	for c := range codes {
		got[c]++
	}
	if got[http.StatusNoContent] != 1 || got[http.StatusConflict] != 1 {
		t.Fatalf("racing next codes: %v, want one 204 and one 409", got)
	}
	if got := speaker(); got != ids[2] {
		t.Fatalf("speaker after the race: %v, want Cal %s", got, ids[2])
	}
	// The round ends with Cal; a late call naming Cal finds no speaker at all.
	cal := `{"expectedSpeakerId":"` + ids[2] + `"}`
	if resp, _ := doJSON(t, srv, "POST", path+"next", cal, fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("next for Cal: %d", resp.StatusCode)
	}
	if resp, out := doJSON(t, srv, "POST", path+"next", cal, fac); resp.StatusCode != http.StatusConflict || out["error"] != "the turn has already moved on" {
		t.Fatalf("next for Cal after the round: %d %v", resp.StatusCode, out)
	}
}
