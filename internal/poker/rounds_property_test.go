package poker

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/lets-parley/parley/internal/store"
)

type roundSnapshot struct {
	version int64
	writes  int
	votes   int
	open    bool
}

type roundTestTx struct {
	pgx.Tx
	roundSnapshot
	split bool
}

type roundTestRow func(...any) error

func (scan roundTestRow) Scan(dest ...any) error { return scan(dest...) }

func (tx *roundTestTx) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	return roundTestRow(func(dest ...any) error {
		switch {
		case strings.Contains(sql, "poker_round_version from sessions"):
			*dest[0].(*string) = "current"
			*dest[1].(*int64) = tx.version
		case strings.Contains(sql, "split_revision") && strings.Contains(sql, "from stories"):
			*dest[0].(*bool) = tx.split
		default:
			return errors.New("unexpected round query")
		}
		return nil
	})
}

func (tx *roundTestTx) Exec(_ context.Context, sql string, _ ...any) (pgconn.CommandTag, error) {
	switch {
	case strings.HasPrefix(sql, "delete from votes "):
		tx.votes = 0
	case strings.HasPrefix(sql, "update sessions set revealed = false"):
		tx.open = true
		tx.version++
		tx.writes++
	case strings.HasPrefix(sql, "update sessions set revealed = true"):
		tx.open = false
		tx.writes++
	default:
		return pgconn.CommandTag{}, errors.New("unexpected round write")
	}
	return pgconn.CommandTag{}, nil
}

func FuzzRoundTransitions(f *testing.F) {
	f.Add(false, []byte{0, 1, 2, 4, 8})
	f.Add(true, []byte{8, 0, 1, 2, 4})
	f.Add(true, []byte{1, 3, 0, 5, 1})
	f.Fuzz(func(t *testing.T, split bool, actions []byte) {
		ctx := t.Context()
		tx := &roundTestTx{split: split, roundSnapshot: roundSnapshot{version: 10, votes: 3, open: true}}
		want := tx.roundSnapshot
		sess := store.Session{ID: "room", Config: []byte("{}")}
		// Small action sequences cover multiple round revisions without DB I/O.
		for i, action := range actions[:min(len(actions), 32)] {
			reset, oldVersion := action&1 != 0, action&2 != 0
			wrongStory, legacy := action&4 != 0, action&8 != 0
			expected := want.version
			if oldVersion {
				expected--
			}
			body := voteBody{StoryID: "current", ExpectedRoundVersion: &expected}
			if wrongStory {
				body.StoryID = "previous"
			}
			if legacy {
				body.ExpectedRoundVersion = nil
			}

			transition := revealRound
			if reset {
				transition = resetRound
			}
			err := transition(ctx, tx, sess, body)
			allowed := !oldVersion && !wrongStory
			if legacy {
				allowed = !split
			}
			if allowed {
				if err != nil {
					t.Fatalf("step %d: current round rejected: %v", i, err)
				}
				want.writes++
				want.open = reset
				if reset {
					want.version++
					want.votes = 0
				}
			} else if !errors.Is(err, errRoundReview) {
				t.Fatalf("step %d: stale round returned %v, want %v", i, err, errRoundReview)
			}
			if tx.roundSnapshot != want {
				t.Fatalf("step %d: state %+v, want %+v", i, tx.roundSnapshot, want)
			}
		}
	})
}
