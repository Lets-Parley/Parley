package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// A facilitator-set estimate saved over the revealed round on the table records that
// round, as a Poker acceptance does (#1430); anywhere else it records none.
func TestFacilitatorSetEstimateRecordsTheRevealedRound(t *testing.T) {
	cases := []struct {
		name string
		// The story to estimate, after its round was revealed on the table.
		setup     func(t *testing.T) (*roundFixture, string)
		fields    string
		want      int
		wantRound bool
	}{
		{name: "flat story on the table", setup: flatRevealed, fields: `"acceptanceMode":"facilitator-set"`, want: http.StatusNoContent, wantRound: true},
		{name: "flat story, compatibility default", setup: flatRevealed, fields: ``, want: http.StatusNoContent, wantRound: true},
		{name: "split child on the table", setup: childRevealed, fields: `"acceptanceMode":"facilitator-set"`, want: http.StatusNoContent, wantRound: true},
		{name: "story off the table", setup: offTable, fields: `"acceptanceMode":"facilitator-set"`, want: http.StatusNoContent, wantRound: false},
		{name: "committed parent on the table", setup: parentRevealed, fields: `"acceptanceMode":"facilitator-set"`, want: http.StatusConflict},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f, target := tc.setup(t)
			before := currentStory(splitState(t, f.srv, f.id, f.fac), target)
			fields := fmt.Sprintf(`"estimate":"8","expectedRevision":%v`, before["contentRevision"])
			if tc.fields != "" {
				fields += "," + tc.fields
			}
			if resp := patchStory(t, f.srv, f.id, target, fields, f.fac); resp.StatusCode != tc.want {
				t.Fatalf("save: %d want %d", resp.StatusCode, tc.want)
			}
			if tc.want != http.StatusNoContent {
				return
			}
			// What a member's client receives.
			env := splitState(t, f.srv, f.id, f.member)
			s := currentStory(env, target)
			if s["estimate"] != "8" || s["estimateProvenance"] != "facilitator-set" {
				t.Fatalf("saved story: %v", s)
			}
			round := env["state"].(map[string]any)["roundVersion"]
			if tc.wantRound && s["acceptedRoundVersion"] != round {
				t.Fatalf("acceptedRoundVersion %v, want the revealed round %v", s["acceptedRoundVersion"], round)
			}
			if !tc.wantRound && s["acceptedRoundVersion"] != nil {
				t.Fatalf("acceptedRoundVersion %v, want none off the table", s["acceptedRoundVersion"])
			}
		})
	}
}

func TestPokerAcceptanceInALaterRoundReplacesAFacilitatorSetRound(t *testing.T) {
	f, story := flatRevealed(t)
	first := splitState(t, f.srv, f.id, f.fac)
	if resp := patchStory(t, f.srv, f.id, story, fmt.Sprintf(`"estimate":"8","expectedRevision":%v,"acceptanceMode":"facilitator-set"`, currentStory(first, story)["contentRevision"]), f.fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("override: %d", resp.StatusCode)
	}
	splitAction(t, f.srv, f.id, "reset", map[string]any{"storyId": story, "expectedRoundVersion": first["state"].(map[string]any)["roundVersion"]}, f.fac, http.StatusNoContent)
	env := splitState(t, f.srv, f.id, f.fac)
	round := env["state"].(map[string]any)["roundVersion"]
	if round == first["state"].(map[string]any)["roundVersion"] {
		t.Fatal("reset did not start a new round")
	}
	splitAction(t, f.srv, f.id, "vote", map[string]any{"storyId": story, "value": "5", "expectedRoundVersion": round}, f.member, http.StatusNoContent)
	splitAction(t, f.srv, f.id, "reveal", map[string]any{"storyId": story, "expectedRoundVersion": round}, f.fac, http.StatusNoContent)
	s := currentStory(splitState(t, f.srv, f.id, f.fac), story)
	if resp := patchStory(t, f.srv, f.id, story, fmt.Sprintf(`"estimate":"5","expectedRevision":%v,"acceptanceMode":"poker","expectedScopeRevision":%v,"expectedRoundVersion":%v`, s["contentRevision"], s["scopeRevision"], round), f.fac); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("poker acceptance: %d", resp.StatusCode)
	}
	s = currentStory(splitState(t, f.srv, f.id, f.member), story)
	if s["estimate"] != "5" || s["estimateProvenance"] != "poker" || s["acceptedRoundVersion"] != round {
		t.Fatalf("later Poker acceptance: %v (round %v)", s, round)
	}
}

type roundFixture struct {
	srv         *httptest.Server
	fac, member *http.Cookie
	id          string
}

func revealOnTable(t *testing.T, f *roundFixture, story string) {
	t.Helper()
	round := splitState(t, f.srv, f.id, f.fac)["state"].(map[string]any)["roundVersion"]
	splitAction(t, f.srv, f.id, "vote", map[string]any{"storyId": story, "value": "5", "expectedRoundVersion": round}, f.member, http.StatusNoContent)
	splitAction(t, f.srv, f.id, "reveal", map[string]any{"storyId": story, "expectedRoundVersion": round}, f.fac, http.StatusNoContent)
}

func flatRevealed(t *testing.T) (*roundFixture, string) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Override round")
	f := &roundFixture{srv: srv, fac: fac, member: member, id: id}
	story := addStory(t, srv, id, "Flat", fac)
	selectStory(t, srv, id, story, fac)
	revealOnTable(t, f, story)
	return f, story
}

func offTable(t *testing.T) (*roundFixture, string) {
	f, _ := flatRevealed(t)
	return f, addStory(t, f.srv, f.id, "Waiting", f.fac)
}

func childRevealed(t *testing.T) (*roundFixture, string) {
	split := commitSplitOnDeck(t, "Child override", "fibonacci", "One", "Two")
	f := &roundFixture{srv: split.srv, fac: split.facilitator, member: split.member, id: split.sessionID}
	selectStory(t, f.srv, f.id, split.children[0], f.fac)
	revealOnTable(t, f, split.children[0])
	return f, split.children[0]
}

func parentRevealed(t *testing.T) (*roundFixture, string) {
	split := commitSplitOnDeck(t, "Parent override", "fibonacci", "One", "Two")
	f := &roundFixture{srv: split.srv, fac: split.facilitator, member: split.member, id: split.sessionID}
	selectStory(t, f.srv, f.id, split.parentID, f.fac)
	revealOnTable(t, f, split.parentID)
	return f, split.parentID
}
