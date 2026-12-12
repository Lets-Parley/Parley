package standup

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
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
	rec := httptest.NewRecorder()
	defer func() {
		if rec.Code >= 400 {
			t.Log(rec.Body.String())
		}
	}()
	fn(rec, httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body)), session.ActionCtx{
		Pool: pool, Session: sess, UserID: userID,
		Presence:  &store.Presence{Pool: pool, ReplicaID: "test", Window: time.Minute},
		Broadcast: func(context.Context, string) {},
	})
	return rec.Code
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

// The state names who Done hands to, by the same rule advance uses: a
// member who left is passed over, so Ben's Done ends the round. A guest's
// frame carries that one answer and no per-author eligibility.
func TestStateServesTheNextSpeaker(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	if st := buildStandupState(t, pool, sess); st.NextSpeakerID == nil || *st.NextSpeakerID != ids[1] {
		t.Fatalf("next while Ann speaks = %v, want Ben", st.NextSpeakerID)
	}
	if _, err := pool.Exec(context.Background(), "delete from members where space_id = $1 and user_id = $2", sess.SpaceID, ids[2]); err != nil {
		t.Fatal(err)
	}
	if code := roundCall(t, pool, sess, ids[0], next, ""); code != http.StatusNoContent {
		t.Fatalf("next: %d", code)
	}
	st := buildStandupState(t, pool, sess)
	if st.NextSpeakerID == nil || *st.NextSpeakerID != "" {
		t.Fatalf("next while Ben speaks with Cal gone = %v, want \"\"", st.NextSpeakerID)
	}
	blob, err := json.Marshal(st.ForGuest())
	if err != nil {
		t.Fatal(err)
	}
	var wire struct {
		Entries []map[string]any `json:"entries"`
	}
	if err := json.Unmarshal(blob, &wire); err != nil {
		t.Fatal(err)
	}
	for _, e := range wire.Entries {
		keys := make([]string, 0, len(e))
		for k := range e {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		if got := strings.Join(keys, ","); got != "blockers,name,position,postedAt,ready,skipped,today,userId,yesterday" {
			t.Fatalf("guest entry keys %s: per-author eligibility must not reach a guest", got)
		}
	}
	if code := roundCall(t, pool, sess, ids[1], next, ""); code != http.StatusNoContent {
		t.Fatalf("Ben's Done: %d", code)
	}
	if who, _ := speakerAndVersion(t, pool, sess.ID); who != "" {
		t.Fatalf("after Ben's Done the speaker is %q, want the round over", who)
	}
}

// A Done sent for an outcome the server no longer agrees with is refused,
// and nothing is written.
func TestAdvanceRefusesAStaleNext(t *testing.T) {
	pool := testPool(t)
	sess, ids := startedRound(t, pool)
	_, before := speakerAndVersion(t, pool, sess.ID)
	code := roundCall(t, pool, sess, ids[0], next, `{"expectedSpeakerId":"`+ids[0]+`","expectedNextId":""}`)
	if code != http.StatusConflict {
		t.Fatalf("stale next: %d, want 409", code)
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
