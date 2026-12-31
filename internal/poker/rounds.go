package poker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/store"
)

var errRoundReview = errors.New("round changed or explicit review required")

type roundReview struct {
	ExpectedRoundVersion   *int64  `json:"expectedRoundVersion"`
	ExpectedCurrentStoryID *string `json:"expectedCurrentStoryId"`
}

func roundIdentity(ctx context.Context, tx pgx.Tx, sessionID string) (string, int64, error) {
	var id string
	var version int64
	err := tx.QueryRow(ctx, `select coalesce(current_story_id::text,''),poker_round_version from sessions where id=$1`, sessionID).Scan(&id, &version)
	return id, version, err
}

func checkRound(ctx context.Context, tx pgx.Tx, sess store.Session, storyID string, expected *int64) error {
	id, version, err := roundIdentity(ctx, tx, sess.ID)
	if err != nil {
		return err
	}
	var split bool
	if id != "" {
		if err := tx.QueryRow(ctx, `select parent_id is not null or split_revision>0 from stories where id=$1 and session_id=$2`, id, sess.ID).Scan(&split); err != nil {
			return err
		}
	}
	if split && (expected == nil || storyID != id) {
		return errRoundReview
	}
	if expected != nil && (*expected != version || storyID != id) {
		return errRoundReview
	}
	return nil
}

func checkReviewedRound(ctx context.Context, tx pgx.Tx, sess store.Session, review roundReview) error {
	id, version, err := roundIdentity(ctx, tx, sess.ID)
	if err != nil {
		return err
	}
	if review.ExpectedRoundVersion == nil || review.ExpectedCurrentStoryID == nil || *review.ExpectedRoundVersion != version || *review.ExpectedCurrentStoryID != id {
		return errRoundReview
	}
	return nil
}

func checkFinished(ctx context.Context, tx pgx.Tx, sess store.Session, review roundReview) error {
	if err := checkReviewedRound(ctx, tx, sess, review); err != nil {
		return err
	}
	if *review.ExpectedCurrentStoryID == "" {
		return nil
	}
	var finished bool
	if err := tx.QueryRow(ctx, `select estimate is not null and accepted_round_version is not distinct from $3::bigint
and ((parent_id is null and split_revision=0) or accepted_scope_revision=scope_revision)
from stories where session_id=$1 and id=$2`, sess.ID, *review.ExpectedCurrentStoryID, *review.ExpectedRoundVersion).Scan(&finished); err != nil {
		return err
	}
	if !sess.Revealed || !finished {
		return errRoundReview
	}
	return nil
}

func reviewEndingRoundOf(ctx context.Context, tx pgx.Tx, sess store.Session, storyID string, isConfirmed bool, review roundReview) error {
	id, version, err := roundIdentity(ctx, tx, sess.ID)
	if err != nil {
		return err
	}
	if id != storyID {
		return nil
	}
	var saved *int64
	if err := tx.QueryRow(ctx, `select accepted_round_version from stories where id=$1 and session_id=$2`, id, sess.ID).Scan(&saved); err != nil {
		return err
	}
	if !sess.Revealed || saved == nil || *saved != version {
		if !isConfirmed {
			return errRoundReview
		}
		return checkReviewedRound(ctx, tx, sess, review)
	}
	return nil
}

func clearStoryRound(ctx context.Context, tx pgx.Tx, storyID string) error {
	if _, err := tx.Exec(ctx, `delete from votes where story_id=$1`, storyID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `delete from round_voters where story_id=$1`, storyID)
	return err
}

func revealRound(ctx context.Context, tx pgx.Tx, sess store.Session, b voteBody) error {
	if err := checkRound(ctx, tx, sess, b.StoryID, b.ExpectedRoundVersion); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, "update sessions set revealed = true, version = version + 1 where id = $1", sess.ID)
	return err
}

func resetRound(ctx context.Context, tx pgx.Tx, sess store.Session, b voteBody) error {
	if err := checkRound(ctx, tx, sess, b.StoryID, b.ExpectedRoundVersion); err != nil {
		return err
	}
	if b.ExpectedRevealed != nil && *b.ExpectedRevealed != sess.Revealed {
		return errRoundReview
	}
	if b.ExpectedVoteCount != nil {
		if b.ExpectedRoundVersion == nil || b.StoryID == "" {
			return errRoundReview
		}
		var count int
		if err := tx.QueryRow(ctx, "select count(*) from votes where story_id=$1", b.StoryID).Scan(&count); err != nil {
			return err
		}
		if count != *b.ExpectedVoteCount {
			return errRoundReview
		}
	}
	if _, err := tx.Exec(ctx,
		"delete from votes where story_id = (select current_story_id from sessions where id = $1)", sess.ID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, "update sessions set revealed = false, poker_round_version = poker_round_version + 1, version = version + 1 where id = $1", sess.ID); err != nil {
		return err
	}
	var cfg Config
	if err := json.Unmarshal(sess.Config, &cfg); err != nil {
		return fmt.Errorf("reading poker config: %w", err)
	}
	if !cfg.OpenVoting {
		// A closed round's denominator is who is connected, and it has
		// no roster: recording one here would change that quietly.
		return nil
	}
	var storyID string
	if err := tx.QueryRow(ctx,
		"select coalesce(current_story_id::text,'') from sessions where id = $1", sess.ID).Scan(&storyID); err != nil {
		return err
	}
	if storyID == "" {
		return nil
	}
	return snapshotVoters(ctx, tx, sess, storyID)
}
