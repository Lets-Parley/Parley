package api

import "testing"

func TestPokerDealerOperations(t *testing.T) {
	srv := testServer(t)
	fac, member, id := setupSession(t, srv, "Dealer operations")
	state := func() map[string]any { return splitState(t, srv, id, fac)["state"].(map[string]any) }
	create := map[string]any{"operationId": "queue", "title": "First"}
	for range 2 {
		splitAction(t, srv, id, "stories", create, fac, 204)
	}
	first := lastStory(t, srv, id, fac)["id"]
	deal := map[string]any{"operationId": "deal", "title": "Second", "notes": "Details", "ref": "PAR-10", "expectedCurrentStoryId": "", "expectedRoundVersion": state()["roundVersion"]}
	splitAction(t, srv, id, "add-and-deal", deal, member, 403)
	splitAction(t, srv, id, "add-and-deal", deal, fac, 204)
	second := lastStory(t, srv, id, fac)
	current := state()
	if current["currentStoryId"] != second["id"] || second["notes"] != "Details" || second["ref"] != "PAR-10" || second["title"] != "Second" || len(current["stories"].([]any)) != 2 {
		t.Fatal(current)
	}
	splitAction(t, srv, id, "vote", map[string]any{"storyId": second["id"], "value": "5"}, member, 204)
	round := current["roundVersion"]
	splitAction(t, srv, id, "reset", map[string]any{"storyId": second["id"], "expectedRoundVersion": round, "expectedVoteCount": 0}, fac, 409)
	splitAction(t, srv, id, "reveal", map[string]any{"storyId": second["id"], "expectedRoundVersion": round}, fac, 204)
	splitAction(t, srv, id, "reset", map[string]any{"storyId": second["id"], "expectedRoundVersion": round, "expectedVoteCount": 1, "expectedRevealed": false}, fac, 409)
	selectFirst := map[string]any{"storyId": first, "requireFinished": true, "expectedCurrentStoryId": second["id"], "expectedRoundVersion": round}
	splitAction(t, srv, id, "select", selectFirst, fac, 409)
	splitAction(t, srv, id, "add-and-deal", map[string]any{"title": "Third", "operationId": "new", "expectedCurrentStoryId": second["id"], "expectedRoundVersion": round}, fac, 409)
	splitAction(t, srv, id, "select", map[string]any{"storyId": second["id"], "leaveUnestimated": true, "expectedCurrentStoryId": second["id"], "expectedRoundVersion": round}, fac, 204)
	selectFirst["expectedCurrentStoryId"] = ""
	selectFirst["expectedRoundVersion"] = state()["roundVersion"]
	splitAction(t, srv, id, "select", selectFirst, fac, 204)
	splitAction(t, srv, id, "add-and-deal", deal, fac, 204)
	deal["title"] = "Changed"
	splitAction(t, srv, id, "add-and-deal", deal, fac, 409)
	after := state()
	if after["currentStoryId"] != first || len(after["stories"].([]any)) != 2 || len(lastStory(t, srv, id, fac)["votedUserIds"].([]any)) != 1 {
		t.Fatal(after)
	}
}
