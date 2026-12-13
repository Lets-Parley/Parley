package standup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// roundCall runs one standup action as userID and returns the status.
func roundCall(t *testing.T, pool *pgxpool.Pool, sess store.Session, userID string, fn session.ActionFunc, body string) int {
	t.Helper()
	code, _ := roundCallCounting(t, pool, sess, userID, fn, body)
	return code
}

// roundCallCounting is roundCall that also reports how many times the room
// was told to refresh.
func roundCallCounting(t *testing.T, pool *pgxpool.Pool, sess store.Session, userID string, fn session.ActionFunc, body string) (int, int) {
	t.Helper()
	broadcasts := 0
	rec := httptest.NewRecorder()
	defer func() {
		if rec.Code >= 400 {
			t.Log(rec.Body.String())
		}
	}()
	fn(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)), session.ActionCtx{
		Pool: pool, Session: sess, UserID: userID,
		Presence:  &store.Presence{Pool: pool, ReplicaID: "test", Window: time.Minute},
		Broadcast: func(context.Context, string) { broadcasts++ },
	})
	return rec.Code, broadcasts
}

// startedRound seeds Ann, Ben and Cal (Ann facilitates), all connected, and
// starts the round: Ann speaks first.
func startedRound(t *testing.T, pool *pgxpool.Pool) (store.Session, []string) {
	t.Helper()
	sess, ids := seed(t, pool, `{}`, "Ann", "Ben", "Cal")
	p := &store.Presence{Pool: pool, ReplicaID: "test", Window: time.Minute}
	for _, id := range ids {
		if err := p.Join(context.Background(), sess.ID, id); err != nil {
			t.Fatal(err)
		}
		if err := p.Seen(context.Background(), sess.ID, id); err != nil {
			t.Fatal(err)
		}
	}
	if code := roundCall(t, pool, sess, ids[0], start, ""); code != http.StatusNoContent {
		t.Fatalf("start: %d", code)
	}
	return sess, ids
}

func speakerAndVersion(t *testing.T, pool *pgxpool.Pool, sessionID string) (string, int) {
	t.Helper()
	var who *string
	var v int
	if err := pool.QueryRow(context.Background(),
		"select current_speaker_id::text, version from sessions where id = $1", sessionID).Scan(&who, &v); err != nil {
		t.Fatal(err)
	}
	if who == nil {
		return "", v
	}
	return *who, v
}

// The state says what Done does, by the same rule advance uses: a member who
// left is passed over, so Ben's Done ends the round.
func TestStateServesTheTurnOutcome(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	st := buildStandupState(t, pool, sess)
	if st.TurnEndsRound == nil || *st.TurnEndsRound || st.NextSpeakerID == nil || *st.NextSpeakerID != ids[1] {
		t.Fatalf("while Ann speaks: ends %v next %v, want false and Ben", st.TurnEndsRound, st.NextSpeakerID)
	}
	if _, err := pool.Exec(context.Background(), "delete from members where space_id = $1 and user_id = $2", sess.SpaceID, ids[2]); err != nil {
		t.Fatal(err)
	}
	if code := roundCall(t, pool, sess, ids[0], next, ""); code != http.StatusNoContent {
		t.Fatalf("next: %d", code)
	}
	st = buildStandupState(t, pool, sess)
	if st.TurnEndsRound == nil || !*st.TurnEndsRound || st.NextSpeakerID != nil {
		t.Fatalf("while Ben speaks with Cal gone: ends %v next %v, want true and none", st.TurnEndsRound, st.NextSpeakerID)
	}
	if code := roundCall(t, pool, sess, ids[1], next, ""); code != http.StatusNoContent {
		t.Fatalf("Ben's Done: %d", code)
	}
	if who, _ := speakerAndVersion(t, pool, sess.ID); who != "" {
		t.Fatalf("after Ben's Done the speaker is %q, want the round over", who)
	}
}

// guestOutcome is the turn outcome a link guest's frame carries, through
// RedactForGuest: with the guest's id (the HTTP read and a socket's first
// frame) and with "" (the broadcast every guest socket is sent).
func guestOutcome(t *testing.T, st State, presence []string, facilitator, selfID string) map[string]any {
	t.Helper()
	env := session.Envelope{FacilitatorID: facilitator, Presence: presence, State: st}
	blob, err := json.Marshal(env.RedactForGuest(selfID).State)
	if err != nil {
		t.Fatal(err)
	}
	var wire map[string]any
	if err := json.Unmarshal(blob, &wire); err != nil {
		t.Fatal(err)
	}
	return map[string]any{"turnEndsRound": wire["turnEndsRound"], "nextSpeakerId": wire["nextSpeakerId"]}
}

// A guest is told whether Done ends the round, but is never handed the id of
// a next speaker its roster does not show.
func TestGuestFrameHidesAnUnseenNextSpeaker(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	st := buildStandupState(t, pool, sess)
	for _, self := range []string{"guest-1", ""} {
		if got := guestOutcome(t, st, []string{ids[0]}, ids[0], self); got["turnEndsRound"] != false || got["nextSpeakerId"] != nil {
			t.Fatalf("self %q, Ben not in the room: %v, want turnEndsRound false and no id", self, got)
		}
		if got := guestOutcome(t, st, []string{ids[0], ids[1]}, ids[0], self); got["turnEndsRound"] != false || got["nextSpeakerId"] != ids[1] {
			t.Fatalf("self %q, Ben in the room: %v, want turnEndsRound false and Ben", self, got)
		}
	}
}

// A closed room has no live turn, so it says nothing about one.
func TestClosedRoomServesNoTurnOutcome(t *testing.T) {
	pool := testPool(t)
	sess, _ := startedRound(t, pool)
	if _, err := pool.Exec(context.Background(), "update sessions set ended_at = now() where id = $1", sess.ID); err != nil {
		t.Fatal(err)
	}
	if st := buildStandupState(t, pool, sess); st.TurnEndsRound != nil || st.NextSpeakerID != nil {
		t.Fatalf("closed room: ends %v next %v, want neither", st.TurnEndsRound, st.NextSpeakerID)
	}
}

// A Done sent for an outcome the server no longer agrees with is refused:
// nothing is written and nobody is told to refresh.
func TestAdvanceRefusesAStaleNext(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	_, before := speakerAndVersion(t, pool, sess.ID)
	code, broadcasts := roundCallCounting(t, pool, sess, ids[0], next, `{"expectedSpeakerId":"`+ids[0]+`","expectedNextId":""}`)
	if code != http.StatusConflict || broadcasts != 0 {
		t.Fatalf("stale next: %d with %d broadcasts, want 409 and none", code, broadcasts)
	}
	if who, v := speakerAndVersion(t, pool, sess.ID); who != ids[0] || v != before {
		t.Fatalf("after a refused Done: speaker %s version %d, want Ann at %d", who, v, before)
	}
	if code := roundCall(t, pool, sess, ids[0], next, `{"expectedSpeakerId":"`+ids[0]+`","expectedNextId":"`+ids[1]+`"}`); code != http.StatusNoContent {
		t.Fatalf("matching next: %d", code)
	}
}

// Start begins a new round, so a skip from the last one does not carry over:
// the felt, the button and advance all count Ann again.
func TestRestartClearsSkips(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	if code := roundCall(t, pool, sess, ids[0], skip, ""); code != http.StatusNoContent {
		t.Fatalf("skip: %d", code)
	}
	if code := roundCall(t, pool, sess, ids[0], start, ""); code != http.StatusNoContent {
		t.Fatalf("restart: %d", code)
	}
	st := buildStandupState(t, pool, sess)
	if st.Entries[0].Skipped {
		t.Fatal("Ann is still skipped after a restart")
	}
	if code := roundCall(t, pool, sess, ids[0], next, `{"expectedSpeakerId":"`+ids[0]+`","expectedNextId":"`+ids[1]+`"}`); code != http.StatusNoContent {
		t.Fatalf("advance after restart: %d", code)
	}
	if who, _ := speakerAndVersion(t, pool, sess.ID); who != ids[1] {
		t.Fatalf("after restart and Done the speaker is %s, want Ben", who)
	}
}

// A Done retried across a restart with the same speakers names the old turn's
// start, so it is refused rather than ending the new turn.
func TestAdvanceRefusesAStaleTurnAfterRestart(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	var old time.Time
	if err := pool.QueryRow(context.Background(), "select speaker_started_at from sessions where id = $1", sess.ID).Scan(&old); err != nil {
		t.Fatal(err)
	}
	if code := roundCall(t, pool, sess, ids[0], start, ""); code != http.StatusNoContent {
		t.Fatalf("restart: %d", code)
	}
	_, before := speakerAndVersion(t, pool, sess.ID)
	stamp, _ := old.MarshalJSON()
	body := `{"expectedSpeakerId":"` + ids[0] + `","expectedNextId":"` + ids[1] + `","speakerStartedAt":` + string(stamp) + `}`
	if code := roundCall(t, pool, sess, ids[0], next, body); code != http.StatusConflict {
		t.Fatalf("stale retry after restart: %d, want 409", code)
	}
	if code := roundCall(t, pool, sess, ids[0], next, `{"speakerStartedAt":"yesterday"}`); code != http.StatusBadRequest {
		t.Fatalf("malformed speakerStartedAt: %d, want 400", code)
	}
	if who, v := speakerAndVersion(t, pool, sess.ID); who != ids[0] || v != before {
		t.Fatalf("after a refused retry: speaker %s version %d, want Ann at %d", who, v, before)
	}
	var live time.Time
	if err := pool.QueryRow(context.Background(), "select speaker_started_at from sessions where id = $1", sess.ID).Scan(&live); err != nil {
		t.Fatal(err)
	}
	stamp, _ = live.MarshalJSON()
	body = `{"expectedSpeakerId":"` + ids[0] + `","expectedNextId":"` + ids[1] + `","speakerStartedAt":` + string(stamp) + `}`
	if code := roundCall(t, pool, sess, ids[0], next, body); code != http.StatusNoContent {
		t.Fatalf("matching turn: %d", code)
	}
	// An explicit null is the same as leaving the field out.
	if code := roundCall(t, pool, sess, ids[0], next, `{"expectedSpeakerId":"`+ids[1]+`","speakerStartedAt":null}`); code != http.StatusNoContent {
		t.Fatalf("null speakerStartedAt: %d", code)
	}
}
