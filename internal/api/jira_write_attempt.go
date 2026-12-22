package api

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"
)

type jiraWriteAttempt struct {
	id             string
	desired        float64
	started        time.Time
	requiresReview bool
}

const jiraWriteAttemptTarget = `org_id = $1 and cloud_id = $2 and issue_key = $3 and field_id = $4`

func loadJiraWriteAttempt(ctx context.Context, tx pgx.Tx, dest []any) (jiraWriteAttempt, error) {
	var attempt jiraWriteAttempt
	err := tx.QueryRow(ctx, `select attempt_id::text, desired, started_at, requires_review
		from jira_write_attempts where `+jiraWriteAttemptTarget, dest...).
		Scan(&attempt.id, &attempt.desired, &attempt.started, &attempt.requiresReview)
	if err == pgx.ErrNoRows {
		err = nil
	}
	return attempt, err
}

// The marker must commit on a different connection before dispatch. The
// advisory transaction stays open until receipt processing is complete.
func (a *app) startJiraWriteAttempt(ctx context.Context, dest []any, previous string, desired float64) (string, error) {
	var id string
	var err error
	if previous == "" {
		err = a.pool.QueryRow(ctx, `insert into jira_write_attempts (org_id, cloud_id, issue_key, field_id, desired)
			values ($1, $2, $3, $4, $5) returning attempt_id::text`, append(dest, desired)...).Scan(&id)
	} else {
		// A match for the successor alone cannot resolve the earlier request.
		err = a.pool.QueryRow(ctx, `update jira_write_attempts set attempt_id = gen_random_uuid(), desired = $5, started_at = now(), requires_review = true
			where `+jiraWriteAttemptTarget+` and attempt_id = $6 returning attempt_id::text`, append(dest, desired, previous)...).Scan(&id)
	}
	return id, err
}

func finishJiraWriteAttempt(ctx context.Context, tx pgx.Tx, dest []any, id string, restore jiraWriteAttempt) error {
	query := `delete from jira_write_attempts where ` + jiraWriteAttemptTarget + ` and attempt_id = $5 returning 1`
	args := append(dest, id)
	if restore.id != "" {
		// The rejected successor did not resolve the earlier attempt.
		query = `update jira_write_attempts set attempt_id = gen_random_uuid(), desired = $6, started_at = $7, requires_review = $8
			where ` + jiraWriteAttemptTarget + ` and attempt_id = $5 returning 1`
		args = append(args, restore.desired, restore.started, restore.requiresReview)
	}
	var one int
	return tx.QueryRow(ctx, query, args...).Scan(&one)
}

func (a jiraWriteAttempt) reviewID(guard []any, current *float64) string {
	// The guard binds the review to the destination, story revisions, saved
	// estimate, facilitator, and grant. The marker ID stays server-side.
	binding, err := json.Marshal([]any{guard, current})
	if err != nil {
		return ""
	}
	mac := hmac.New(sha256.New, []byte(a.id))
	mac.Write(binding)
	return hex.EncodeToString(mac.Sum(nil))
}
