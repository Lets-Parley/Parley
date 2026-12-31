package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/board"
	"github.com/lets-parley/parley/internal/poker"
	"github.com/lets-parley/parley/internal/retro"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/standup"
)

// linkGuestVerb is the table's own claim about one action verb.
//
// There are two independent facilitator gates in this codebase and the table
// pins both, because either one alone would hide the loss of the other:
//
//   - facilitatorOnly mirrors the dispatcher's session.Action.FacilitatorOnly
//     flag, which answers 403 before the handler runs. It is written out here
//     rather than read from the registry on purpose: reading it would make the
//     expectation follow the flag, so clearing the flag would silently rewrite
//     what the test asserts instead of failing it.
//   - refused is what a link guest actually gets. It is not implied by the
//     flag: poker's story edit carries no dispatcher flag and is still refused,
//     because store.WithActiveSession's own facilitator argument turns it away
//     inside the handler.
//
// body is what the guest has to send to reach the handler at all on a verb it
// is allowed.
type linkGuestVerb struct {
	facilitatorOnly bool
	refused         bool
	body            string
}

// linkGuestActionVerbs classifies every action verb every session kind
// registers, per kind, for a link guest. TestLinkGuestActionVerbs walks the
// kinds' own dispatch tables and fails on any verb missing from here, so
// registering a new action is not mergeable until somebody has decided whether
// a link guest may call it.
//
// The rule, epic decision D3: a link holder is never the facilitator, so every
// verb reserved for the facilitator — by the dispatcher flag or by the store
// layer — is refused with 403, and every other verb is a participate verb the
// guest may call like anybody else in the room.
//
// TestLinkGuestRouteTable covers the *route* `/api/sessions/{id}/actions/
// {action}` with one representative verb; this test covers the verbs behind it.
var linkGuestActionVerbs = map[string]map[string]linkGuestVerb{
	"core.board": {
		"apply":        {body: `{"batch_id":"00000000-0000-4000-8000-000000000001","ops":[{"op":"create","id":"00000000-0000-4000-8000-000000000002","type":"text","x":0,"y":0,"w":100,"h":50,"z":"a0","props":{"size":"m"}}]}`},
		"freeze":       {facilitatorOnly: true, refused: true},
		"unfreeze":     {facilitatorOnly: true, refused: true},
		"list-deleted": {facilitatorOnly: true, refused: true},
	},
	"core.retro": {
		"add-card":        {body: `{"columnId":"puzzles","text":"new"}`},
		"delete-card":     {body: `{"cardId":"c1"}`},
		"edit-card":       {body: `{"cardId":"c2","text":"edited"}`},
		"group-cards":     {body: `{"cardIds":["c3","c4"]}`},
		"move-card":       {body: `{"cardId":"c2"}`},
		"move-group":      {body: `{"groupId":"g7"}`},
		"vote":            {body: `{"cardId":"c2"}`},
		"stamp":           {body: `{"cardId":"c2","x":0,"y":0,"kind":"thanks"}`},
		"remove-stamp":    {body: `{"stampId":"s8"}`},
		"move-stamp":      {body: `{"stampId":"s9","x":1,"y":1}`},
		"add-action":      {body: `{"text":"new"}`},
		"set-owner":       {body: `{"actionId":"a10","owner":"Gus"}`},
		"set-action-done": {body: `{"actionId":"a10","done":true}`},
		"link-action":     {body: `{"actionId":"a10","sourceId":"c2","linked":true}`},
		"delete-action":   {body: `{"actionId":"a11"}`},
		"set-follow-up":   {refused: true, body: `{"actionId":"a1","status":"done"}`},
		"reveal":          {facilitatorOnly: true, refused: true},
		"conceal":         {facilitatorOnly: true, refused: true},
		"set-stage":       {facilitatorOnly: true, refused: true},
		"moderate-card":   {facilitatorOnly: true, refused: true},
		"moderate-stamp":  {facilitatorOnly: true, refused: true},
		"order-by-votes":  {facilitatorOnly: true, refused: true},
		"timer":           {facilitatorOnly: true, refused: true},
	},
	"poker": {
		"dependencies":    {facilitatorOnly: true, refused: true},
		"child":           {facilitatorOnly: true, refused: true},
		"adopt":           {facilitatorOnly: true, refused: true},
		"undo-split":      {facilitatorOnly: true, refused: true},
		"park-drafts":     {facilitatorOnly: true, refused: true},
		"leftover":        {facilitatorOnly: true, refused: true},
		"parent-estimate": {facilitatorOnly: true, refused: true},
		"remove-child":    {facilitatorOnly: true, refused: true},
		"restore-child":   {facilitatorOnly: true, refused: true},
		"stories":         {facilitatorOnly: true, refused: true},
		"add-and-deal":    {facilitatorOnly: true, refused: true},
		"select":          {facilitatorOnly: true, refused: true},
		"reveal":          {facilitatorOnly: true, refused: true},
		"reset":           {facilitatorOnly: true, refused: true},
		"config":          {facilitatorOnly: true, refused: true, body: `{"autoReveal":true}`},
		"story":           {facilitatorOnly: true, refused: true, body: `{"storyId":"{storyId}","title":"Renamed"}`},
		"vote":            {body: `{"storyId":"{storyId}","value":"5"}`},
	},
	"standup": {
		"start": {facilitatorOnly: true, refused: true},
		// next carries no dispatcher flag: the current speaker may end their
		// own turn, a link guest included. The handler still refuses anyone
		// else with 403, under the session row lock — that speaker/non-speaker
		// pair is pinned by TestStandupLinkGuestEndsOwnTurn and
		// TestStandupLinkGuestTakesATurn. Here the guest names a turn that is
		// not current, so the handler answers 409 and nothing moves.
		"next": {body: `{"expectedSpeakerId":"00000000-0000-0000-0000-000000000000"}`},
		"skip": {facilitatorOnly: true, refused: true},
		// Extending a turn that ran out of time is the facilitator's call, by the
		// dispatcher flag, so a link guest is refused before the body is read.
		"wrap-up": {facilitatorOnly: true, refused: true},
		"standup": {body: `{"yesterday":"a","today":"b","blockers":""}`},
		"ready":   {body: `{"ready":true}`},
		// Commitments are a participate verb for the same reason an entry is:
		// a guest speaks in the room it was let into, and every one of these
		// scopes on the caller's own user id. answer and remove name a
		// commitment the guest opened itself — one each, because the map is
		// walked in whatever order Go feels like and a shared id would let
		// remove decide whether answer sees a 404.
		"add":            {body: `{"text":"a commitment"}`},
		"answer":         {body: `{"id":"{answerId}","done":false}`},
		"remove":         {body: `{"id":"{removeId}"}`},
		"drop":           {body: `{"id":"{dropId}"}`},
		"undoCommitment": {body: `{"id":"{undoId}","closedAt":"{closedAt}"}`},
		// The one standup verb a guest may not call. No dispatcher flag — it is
		// not the facilitator's, any member may thank anybody — and refused all
		// the same, by the action's own membership check: a guest holds no
		// members row, and kudos are neither sent nor received by one. The
		// recipient here never gets looked at; the caller is turned away first.
		"kudo": {refused: true, body: `{"to":"00000000-0000-0000-0000-000000000000","text":"thanks"}`},
		// Answering one is refused by the same check: a guest never receives
		// a kudo, so it never has one to answer.
		"answerKudo": {refused: true, body: `{"id":"00000000-0000-0000-0000-000000000000","text":"thanks"}`},
		// A mention asks a member for help, and a guest is not on the team it
		// would be asking. Refused by the action's own membership check, like
		// kudo, before the target is looked at.
		"mention": {refused: true, body: `{"to":"00000000-0000-0000-0000-000000000000","needed":true}`},
	},
}

// TestLinkGuestActionVerbs is the verb-level half of the link authorization
// surface.
//
// What it asserts is the authorization *outcome*, not an exact status: a
// refused verb must answer exactly 403, while an allowed verb must merely reach
// its handler — anything but 401, 403, 404 or 405. A participate verb's exact
// status legitimately depends on the session phase (a standup entry is 204
// while the round is gathering and a poker vote is 204 only once a story is
// selected), so pinning one number here would make the guard flaky in exchange
// for telling us nothing extra about authorization.
func TestLinkGuestActionVerbs(t *testing.T) {
	for _, kind := range []session.Kind{poker.Kind(), standup.Kind(), retro.Kind(), board.Kind(true, nil)} {
		t.Run(kind.Name, func(t *testing.T) {
			srv := testServerWith(t, testPool(t), Options{AllowedOrigin: testOrigin, WhiteboardEnabled: true})
			fac, id, guest := mintAndRedeemKind(t, srv, "Verb Table "+kind.Name, kind.Name)
			if kind.Name == retro.Name {
				seed := func(name, body string) {
					t.Helper()
					resp, result := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/"+name, body, guest)
					if resp.StatusCode != 204 {
						t.Fatalf("seed %s: %d %v", name, resp.StatusCode, result)
					}
				}
				for range 6 {
					seed("add-card", `{"columnId":"puzzles","text":"note"}`)
				}
				seed("group-cards", `{"cardIds":["c5","c6"]}`)
				for range 2 {
					seed("stamp", `{"cardId":"c2","x":0,"y":0,"kind":"idea"}`)
				}
				for range 2 {
					seed("add-action", `{"text":"task"}`)
				}
			}
			storyID := ""
			answerID, removeID, dropID, undoID, closedAt := "", "", "", "", ""
			if kind.Name == "poker" {
				storyID = addStory(t, srv, id, "Story", fac)
				selectStory(t, srv, id, storyID, fac)
			}
			if kind.Name == "standup" {
				answerID = addCommitment(t, srv, id, guest, "to answer")
				removeID = addCommitment(t, srv, id, guest, "to remove")
				dropID = addCommitment(t, srv, id, guest, "to drop")
				undoID = addCommitment(t, srv, id, guest, "to undo")
				resp, receipt := doJSON(t, srv, "POST", "/api/sessions/"+id+"/actions/drop",
					`{"id":"`+undoID+`","undoReceipt":true}`, guest)
				if resp.StatusCode != http.StatusOK {
					t.Fatalf("close with a receipt: %d, want 200", resp.StatusCode)
				}
				closedAt = receipt["closedAt"].(string)
			}
			replace := strings.NewReplacer(
				"{storyId}", storyID, "{answerId}", answerID, "{removeId}", removeID, "{dropId}", dropID, "{undoId}", undoID, "{closedAt}", closedAt)

			want := linkGuestActionVerbs[kind.Name]
			for name, act := range kind.Actions {
				exp, classified := want[name]
				if !classified {
					t.Errorf("kind %q registers action %q, which is not classified in linkGuestActionVerbs — decide whether a link guest may call it", kind.Name, name)
					continue
				}
				if exp.facilitatorOnly != act.FacilitatorOnly {
					t.Errorf("kind %q action %q: registry says FacilitatorOnly=%v, linkGuestActionVerbs says %v — a link guest is never the facilitator, so changing that flag changes what a link guest may do",
						kind.Name, name, act.FacilitatorOnly, exp.facilitatorOnly)
					continue
				}
				path := "/api/sessions/" + id + "/actions/" + name
				got, err := requestStatus(srv, act.Verb, path, replace.Replace(exp.body), guest)
				if err != nil {
					t.Errorf("%s %s: %v", act.Verb, path, err)
					continue
				}
				if exp.refused {
					if got != http.StatusForbidden {
						t.Errorf("%s actions/%s as a link guest: got %d, want 403 — it is reserved for the facilitator", kind.Name, name, got)
					}
					continue
				}
				if kind.Name == retro.Name && got != 204 {
					t.Errorf("retro guest %s returned %d", name, got)
				}
				switch got {
				case http.StatusUnauthorized, http.StatusForbidden, http.StatusNotFound, http.StatusMethodNotAllowed:
					t.Errorf("%s actions/%s as a link guest: got %d, want the handler reached — this is a participate verb", kind.Name, name, got)
				}
			}
			for name := range want {
				if _, ok := kind.Actions[name]; !ok {
					t.Errorf("linkGuestActionVerbs classifies %q for kind %q, which registers no such action", name, kind.Name)
				}
			}
		})
	}
}

// mintAndRedeemKind is mintAndRedeem for a session of a named kind.
func mintAndRedeemKind(t *testing.T, srv *httptest.Server, spaceName, kind string) (fac *http.Cookie, sessionID string, guest *http.Cookie) {
	t.Helper()
	fac = signup(t, srv, "Fay")
	_, sp := createSpace(t, srv, spaceName, fac)
	resp, sess := createSession(t, srv, sp["slug"].(string), kind, "Room", fac)
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("create %s session: %d %v", kind, resp.StatusCode, sess)
	}
	sessionID = sess["id"].(string)
	_, minted := mintLink(t, srv, sessionID, fac)
	token, _ := minted["token"].(string)
	if token == "" {
		t.Fatalf("mint returned no token: %v", minted)
	}
	r, body, guest := redeem(t, srv, token, "Gus")
	if r.StatusCode != http.StatusCreated || guest == nil {
		t.Fatalf("redeem: got %d (%v)", r.StatusCode, body)
	}
	return fac, sessionID, guest
}
