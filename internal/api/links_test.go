package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/store"
)

func mintLink(t *testing.T, srv *httptest.Server, sessionID string, cookie *http.Cookie) (*http.Response, map[string]any) {
	t.Helper()
	return doJSON(t, srv, "POST", "/api/sessions/"+sessionID+"/links", "{}", cookie)
}

func TestMintSessionLinkReturnsTheTokenExactlyOnce(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Links Space")

	resp, body := mintLink(t, srv, id, fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("mint: got %d, want 201 (%v)", resp.StatusCode, body)
	}
	token, _ := body["token"].(string)
	if token == "" {
		t.Fatalf("mint returned no token: %v", body)
	}
	linkID, _ := body["id"].(string)
	if linkID == "" {
		t.Fatalf("mint returned no id: %v", body)
	}

	// The token is never readable again — not by the facilitator who minted
	// it, and not by any other member.
	for name, cookie := range map[string]*http.Cookie{"facilitator": fac, "member": member} {
		resp, list := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", cookie)
		if resp.StatusCode != http.StatusOK {
			t.Fatalf("%s list: got %d, want 200", name, resp.StatusCode)
		}
		links, _ := list["links"].([]any)
		if len(links) != 1 {
			t.Fatalf("%s list = %v, want one link", name, list)
		}
		entry := links[0].(map[string]any)
		if _, ok := entry["token"]; ok {
			t.Fatalf("%s list leaked a token: %v", name, entry)
		}
		if entry["redemptions"].(float64) != 0 {
			t.Fatalf("%s list redemptions = %v, want 0", name, entry["redemptions"])
		}
	}
}

func TestSessionLinkAuthz(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Link Authz Space")
	outsider := signup(t, srv, "Out")

	if resp, _ := mintLink(t, srv, id, member); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("member mint: got %d, want 403", resp.StatusCode)
	}
	if resp, _ := mintLink(t, srv, id, outsider); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("outsider mint: got %d, want 404", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", outsider); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("outsider list: got %d, want 404", resp.StatusCode)
	}

	_, body := mintLink(t, srv, id, fac)
	linkID := body["id"].(string)
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", member); resp.StatusCode != http.StatusForbidden {
		t.Fatalf("member revoke: got %d, want 403", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", outsider); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("outsider revoke: got %d, want 404", resp.StatusCode)
	}
}

func TestRevokeSessionLinkIsIdempotent(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "Link Revoke Space")

	_, body := mintLink(t, srv, id, fac)
	linkID := body["id"].(string)
	for i := 0; i < 2; i++ {
		if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("revoke %d: got %d, want 204", i, resp.StatusCode)
		}
	}
	// A revoked link stays on the list, marked, rather than vanishing: the
	// facilitator has to be able to see that the link they handed out is dead.
	_, list := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", fac)
	entry := list["links"].([]any)[0].(map[string]any)
	if entry["revokedAt"] == nil {
		t.Fatalf("revoked link listed as live: %v", entry)
	}
}

func TestMintSessionLinkRefusedOnAnEndedSession(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "Link Ended Space")

	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close session: got %d", resp.StatusCode)
	}
	if resp, _ := mintLink(t, srv, id, fac); resp.StatusCode != http.StatusConflict {
		t.Fatalf("mint on ended session: got %d, want 409", resp.StatusCode)
	}
}

func TestEndedSessionLinksStayListedAndRevocable(t *testing.T) {
	srv := testServer(t)
	fac, _, id := setupSession(t, srv, "Link Ended List Space")

	_, body := mintLink(t, srv, id, fac)
	linkID := body["id"].(string)
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("close session: got %d", resp.StatusCode)
	}
	resp, list := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", fac)
	if resp.StatusCode != http.StatusOK || len(list["links"].([]any)) != 1 {
		t.Fatalf("list on ended session: got %d, %v", resp.StatusCode, list)
	}
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+linkID, "", fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("revoke on ended session: got %d, want 204", resp.StatusCode)
	}
}

func TestMintSessionLinkHoldsThePerSessionCap(t *testing.T) {
	srv, _ := quotaServer(t, Limits{LinksPerSession: 1})
	fac, _, id := setupSession(t, srv, "Link Cap Space")

	if resp, _ := mintLink(t, srv, id, fac); resp.StatusCode != http.StatusCreated {
		t.Fatalf("first mint: got %d, want 201", resp.StatusCode)
	}
	if resp, _ := mintLink(t, srv, id, fac); resp.StatusCode != http.StatusConflict {
		t.Fatalf("second mint: got %d, want 409", resp.StatusCode)
	}
}

// TestSpaceOwnerManagesLinksWithoutFacilitating pins #1112: an owner of the
// room's own space may mint and revoke its links without holding the seat.
// Every other expectation is the guard's refusal, written out by hand.
func TestSpaceOwnerManagesLinksWithoutFacilitating(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	owner := signup(t, srv, "Olga")
	fac := signup(t, srv, "Finn")
	plain := signup(t, srv, "Pia")
	_, sp := createSpace(t, srv, "Owner Links Space", owner)
	slug := sp["slug"].(string)
	code, _ := sp["passcode"].(string)
	for _, c := range []*http.Cookie{fac, plain} {
		if resp := joinSpace(t, srv, slug, c, code); resp.StatusCode != http.StatusNoContent {
			t.Fatalf("join: %d", resp.StatusCode)
		}
	}
	resp, sess := createSession(t, srv, slug, "poker", "Owner links", fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create session: %d %v", resp.StatusCode, sess)
	}
	id := sess["id"].(string)

	// The facilitator still mints; the owner who does not facilitate mints
	// and revokes, including a link the facilitator minted.
	_, facLink := mintLink(t, srv, id, fac)
	resp, ownLink := mintLink(t, srv, id, owner)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("owner mint: got %d, want 201 (%v)", resp.StatusCode, ownLink)
	}
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+facLink["id"].(string), "", owner); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("owner revoke: got %d, want 204", resp.StatusCode)
	}

	// A link guest is refused at rejectLinkPrincipal.
	guest := redeemAs(t, srv, ownLink["token"].(string), "Gus")
	if resp, _ := mintLink(t, srv, id, guest); resp.StatusCode != http.StatusForbidden {
		t.Errorf("link guest mint: got %d, want 403", resp.StatusCode)
	}

	// A plain member is refused both.
	if resp, _ := mintLink(t, srv, id, plain); resp.StatusCode != http.StatusForbidden {
		t.Errorf("plain member mint: got %d, want 403", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+ownLink["id"].(string), "", plain); resp.StatusCode != http.StatusForbidden {
		t.Errorf("plain member revoke: got %d, want 403", resp.StatusCode)
	}

	// The owner of a different space in the same org is not a member here.
	other := signup(t, srv, "Otto")
	createSpace(t, srv, "Other Owner Space", other)
	if resp, _ := mintLink(t, srv, id, other); resp.StatusCode != http.StatusNotFound {
		t.Errorf("other space owner mint: got %d, want 404", resp.StatusCode)
	}

	// Once a plain member here, owning that other space still earns nothing.
	if resp := joinSpace(t, srv, slug, other, code); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("other owner join: %d", resp.StatusCode)
	}
	if resp, _ := mintLink(t, srv, id, other); resp.StatusCode != http.StatusForbidden {
		t.Errorf("member owning another space mint: got %d, want 403", resp.StatusCode)
	}
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+ownLink["id"].(string), "", other); resp.StatusCode != http.StatusForbidden {
		t.Errorf("member owning another space revoke: got %d, want 403", resp.StatusCode)
	}

	// The facilitator, who owns nothing, revokes a link the owner minted.
	if resp, _ := doJSON(t, srv, "DELETE", "/api/sessions/"+id+"/links/"+ownLink["id"].(string), "", fac); resp.StatusCode != http.StatusNoContent {
		t.Errorf("facilitator revoke of owner link: got %d, want 204", resp.StatusCode)
	}

	// Plain-member status (a demoted owner) is 403; a removed owner, which is
	// what an org revoke leaves behind, is not a member at all and gets 404.
	ctx := context.Background()
	if _, err := pool.Exec(ctx, `update members set role = 'member'
		where space_id = (select space_id from sessions where id = $1)
		and user_id = (select created_by from session_links where id = $2)`, id, ownLink["id"]); err != nil {
		t.Fatal(err)
	}
	if resp, _ := mintLink(t, srv, id, owner); resp.StatusCode != http.StatusForbidden {
		t.Errorf("demoted owner mint: got %d, want 403", resp.StatusCode)
	}
	if _, err := pool.Exec(ctx, `delete from members
		where space_id = (select space_id from sessions where id = $1)
		and user_id = (select created_by from session_links where id = $2)`, id, ownLink["id"]); err != nil {
		t.Fatal(err)
	}
	if resp, _ := mintLink(t, srv, id, owner); resp.StatusCode != http.StatusNotFound {
		t.Errorf("removed owner mint: got %d, want 404", resp.StatusCode)
	}
}

// TestMintRefusesPromptlyWhileMemberRowIsLocked pins the mint's NOWAIT: a
// membership change holding the caller's member row turns the mint into a
// prompt, retryable 503 that writes nothing, instead of a wait that would
// stall the room behind the session lock.
func TestMintRefusesPromptlyWhileMemberRowIsLocked(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	fac, _, id := setupSession(t, srv, "Nowait Space")
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `select 1 from members m join sessions s on s.space_id = m.space_id
		where s.id = $1 and m.user_id = s.facilitator_id for update of m`, id); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	resp, _ := mintLink(t, srv, id, fac)
	if elapsed := time.Since(start); elapsed >= 2*time.Second {
		t.Errorf("mint took %v, want under 2s", elapsed)
	}
	if resp.StatusCode != http.StatusServiceUnavailable || resp.Header.Get("Retry-After") != "1" {
		t.Fatalf("mint: got %d Retry-After %q, want 503 and 1", resp.StatusCode, resp.Header.Get("Retry-After"))
	}
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from session_links where session_id = $1", id).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("links written: %d, want 0", n)
	}
}

// TestLinkGuardAnswersRemovedMemberWithSessionNotFound pins that a member
// removed between requireSessionMember and the role read gets the same 404
// body as the in-transaction recheck, not a 403 that depends on timing.
func TestLinkGuardAnswersRemovedMemberWithSessionNotFound(t *testing.T) {
	srv := testServer(t)
	pool := testDBPool(t)
	_, _, id := setupSession(t, srv, "Removed Guard Space")
	ctx := context.Background()
	var sess store.Session
	var memberID string
	if err := pool.QueryRow(ctx, `select s.space_id, s.facilitator_id, m.user_id from sessions s
		join members m on m.space_id = s.space_id and m.user_id <> s.facilitator_id where s.id = $1`, id,
	).Scan(&sess.SpaceID, &sess.FacilitatorID, &memberID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "delete from members where space_id = $1 and user_id = $2", sess.SpaceID, memberID); err != nil {
		t.Fatal(err)
	}
	a := &app{spaces: &store.Spaces{Pool: pool}}
	h := a.requireFacilitatorOrSpaceOwner(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {
		t.Error("removed member reached the handler")
	}))
	rctx := principal.With(ctx, Principal{UserID: memberID})
	rctx = context.WithValue(rctx, sessionKey{}, sess)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest("POST", "/", nil).WithContext(rctx))
	if rec.Code != http.StatusNotFound || rec.Body.String() != "{\"error\":\"no such session\"}\n" {
		t.Fatalf("got %d %q, want 404 no such session", rec.Code, rec.Body.String())
	}
}
