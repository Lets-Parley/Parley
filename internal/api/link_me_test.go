package api

import (
	"context"
	"net/http"
	"testing"

	"github.com/lets-parley/parley/internal/store"
)

// TestLinkGuestCanReadOwnIdentity pins the one thing a link guest may read
// about itself. A guest whose browser storage is gone — a private window, a
// cleared site, a second device — has nothing left but the cookie, and without
// a way to turn that cookie back into "who am I and which room am I bound to"
// it lands in the name gate, whose POST it is then refused. That is a dead end,
// so the read is open.
func TestLinkGuestCanReadOwnIdentity(t *testing.T) {
	srv := testServer(t)
	_, id, guest := mintAndRedeem(t, srv, "Guest Me Space")

	resp, body := doJSON(t, srv, "GET", "/api/me", "", guest)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/me as a link guest: got %d, want 200 (%v)", resp.StatusCode, body)
	}
	if body["linkSessionId"] != id {
		t.Errorf("linkSessionId = %v, want %s", body["linkSessionId"], id)
	}
	if body["name"] != "Gus" {
		t.Errorf("name = %v, want Gus", body["name"])
	}
	if s, _ := body["linkExpiresAt"].(string); s == "" {
		t.Error("linkExpiresAt is empty — the guest cannot say when its seat runs out")
	}
	if _, ok := body["id"].(string); !ok {
		t.Error("no user id")
	}
	// The whole grant, and nothing beyond it: no space, no slug, no roster, no
	// other session. Any field added here must be one the guest already sees.
	allowed := map[string]bool{
		"id": true, "name": true, "avatarHue": true, "avatarIcon": true,
		"notificationSounds": true,
		"linkSessionId":      true, "linkExpiresAt": true,
	}
	for k := range body {
		if !allowed[k] {
			t.Errorf("GET /api/me leaks %q to a link guest", k)
		}
	}
	if body["notificationSounds"] != false {
		t.Errorf("notificationSounds = %v, want false for a link guest", body["notificationSounds"])
	}
}

// An ordinary account is not a link guest, and must not be described as one:
// the frontend decides whether to render the guest banner from these fields.
func TestOrdinaryUserHasNoLinkFieldsOnMe(t *testing.T) {
	srv := testServer(t)
	fac := signup(t, srv, "Fay")

	resp, body := doJSON(t, srv, "GET", "/api/me", "", fac)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /api/me: got %d, want 200 (%v)", resp.StatusCode, body)
	}
	if _, ok := body["linkSessionId"]; ok {
		t.Errorf("linkSessionId present for an ordinary user: %v", body["linkSessionId"])
	}
	if _, ok := body["linkExpiresAt"]; ok {
		t.Errorf("linkExpiresAt present for an ordinary user: %v", body["linkExpiresAt"])
	}
}

// TestLinkGuestCanSetOwnAvatar pins the one identity write that reshapes a
// guest: its own avatar. It writes the caller's users row and nothing else —
// not the name (renaming stays refused), not anyone else's avatar — and an
// expired or revoked link resolves as nobody, so it answers 401.
func TestLinkGuestCanSetOwnAvatar(t *testing.T) {
	srv := testServer(t)
	fac, id, guest := mintAndRedeem(t, srv, "Guest Avatar Space")
	pool := testDBPool(t)
	_, facMe := doJSON(t, srv, "GET", "/api/me", "", fac)
	facID := facMe["id"].(string)
	if resp, _ := patchAvatar(t, srv, `{"icon":"owl"}`, fac); resp.StatusCode != http.StatusOK {
		t.Fatalf("facilitator avatar: got %d", resp.StatusCode)
	}

	// The body carries a name and another user's id; both must be ignored.
	resp, body := patchAvatar(t, srv, `{"icon":"fox","name":"Fay","id":"`+facID+`"}`, guest)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/me/avatar as a link guest: got %d, want 200 (%v)", resp.StatusCode, body)
	}
	_, me := doJSON(t, srv, "GET", "/api/me", "", guest)
	guestID := me["id"].(string)
	assertAvatarRow(t, pool, guestID, "fox")
	assertAvatarRow(t, pool, facID, "owl")
	if me["name"] != "Gus" || me["avatarIcon"] != "fox" || me["linkSessionId"] != id {
		t.Errorf("guest identity after avatar write = %v, want name Gus, icon fox, bound room kept", me)
	}

	// Revoked: the link's guests resolve as nobody.
	_, list := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", fac)
	linkID := list["links"].([]any)[0].(map[string]any)["id"].(string)
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke: got %d, want 204", resp.StatusCode)
	}
	if resp, _ := patchAvatar(t, srv, `{"icon":"cat"}`, guest); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("revoked guest avatar write: got %d, want 401", resp.StatusCode)
	}
	assertAvatarRow(t, pool, guestID, "fox")

	// Expired: session_tokens.expires_at in the past.
	_, _, guest2 := mintAndRedeem(t, srv, "Guest Avatar Expiry Space")
	hash, err := store.HashToken(guest2.Value)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(context.Background(),
		"update session_tokens set expires_at = now() - interval '1 minute' where token_hash = $1", hash); err != nil {
		t.Fatal(err)
	}
	if resp, _ := patchAvatar(t, srv, `{"icon":"cat"}`, guest2); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("expired guest avatar write: got %d, want 401", resp.StatusCode)
	}
}
