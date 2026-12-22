package api

import (
	"context"
	"crypto/hmac"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/poker"
)

// jiraWriteResult is one story's outcome. Jira's bodies never appear here.
type jiraWriteResult struct {
	StoryID    string   `json:"storyId"`
	Outcome    string   `json:"outcome"`
	Current    *float64 `json:"current,omitempty"`
	Key        string   `json:"key,omitempty"`
	Site       string   `json:"site,omitempty"`
	Field      string   `json:"field,omitempty"`
	Summary    string   `json:"summary,omitempty"`
	Reason     string   `json:"reason,omitempty"`
	Ref        string   `json:"ref,omitempty"`
	RetryAfter *int     `json:"retryAfter,omitempty"`
	ReviewID   string   `json:"reviewId,omitempty"`
}

// JiraWriteDeadline bounds one write request under the server's 30s write
// timeout. A variable so tests can shorten it.
var JiraWriteDeadline = 20 * time.Second

type jiraWriteTarget struct {
	Key   string `json:"key"`
	Site  string `json:"site"`
	Field string `json:"field"`
}

func (t jiraWriteTarget) complete() bool {
	return t.Key != "" && t.Site != "" && t.Field != ""
}

type jiraWriteReplacement struct {
	jiraWriteTarget
	Current *float64 `json:"current"`
}

type jiraWriteReview struct {
	jiraWriteTarget
	ID       string          `json:"reviewId"`
	Current  json.RawMessage `json:"current"`
	observed *float64
}

func (r *jiraWriteReview) valid() bool {
	return r.complete() && r.ID != "" && json.Unmarshal(r.Current, &r.observed) == nil
}

func sameJiraNumber(a, b *float64) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

type jiraWriteItem struct {
	StoryID         string                `json:"storyId"`
	Ref             *string               `json:"ref"`
	Estimate        string                `json:"estimate"`
	ContentRevision int64                 `json:"contentRevision"`
	ScopeRevision   int64                 `json:"scopeRevision"`
	Confirm         *jiraWriteTarget      `json:"confirm"`
	Replace         *jiraWriteReplacement `json:"replace"`
	Retry           *jiraWriteTarget      `json:"retry"`
	Review          *jiraWriteReview      `json:"review"`
}

type jiraWriteStory struct {
	cloudID, key *string
}

// Keep this eligibility rule aligned with poker's estimateNeedsReview state.
const jiraWriteReviewNeeded = `(s.parent_id is not null or s.split_revision > 0) and s.accepted_scope_revision is distinct from s.scope_revision`

// handleJiraWrite writes saved estimates to the space's chosen number field,
// as the facilitator, with up to two independent stories at a time. It checks the
// space's field and site, the caller's write grant and chosen site, and each
// story's provenance. A ref with no provenance is only written once the
// caller confirms the issue Jira names for it.
func (a *app) handleJiraWrite(w http.ResponseWriter, r *http.Request) {
	orgID, ok := a.jiraRoomOrg(w, r)
	if !ok {
		return
	}
	var body struct {
		Items []jiraWriteItem `json:"items"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if len(body.Items) == 0 || len(body.Items) > jira.PageSize {
		writeError(w, http.StatusBadRequest, "give between 1 and 50 items")
		return
	}
	items := make(map[string]jiraWriteItem, len(body.Items))
	ids := make([]string, 0, len(body.Items))
	for _, item := range body.Items {
		_, duplicate := items[item.StoryID]
		if duplicate || item.StoryID == "" || item.Ref == nil || item.Estimate == "" ||
			(item.Confirm != nil && (item.Replace != nil || item.Retry != nil || !item.Confirm.complete())) ||
			(item.Replace != nil && (item.Retry != nil || item.Replace.Current == nil || !item.Replace.complete())) ||
			(item.Retry != nil && !item.Retry.complete()) ||
			(item.Review != nil && (item.Confirm != nil || item.Replace != nil || item.Retry != nil || !item.Review.valid())) {
			writeError(w, http.StatusBadRequest, "each item needs a unique storyId, ref, estimate, and at most one complete confirmation, replacement, retry, or review")
			return
		}
		items[item.StoryID] = item
		ids = append(ids, item.StoryID)
	}
	ctx := r.Context()
	sess := sessionFrom(ctx)
	p, _ := PrincipalFrom(ctx)
	var site, field *string
	if err := a.pool.QueryRow(ctx, "select jira_cloud_id, jira_estimate_field from spaces where id = $1", sess.SpaceID).Scan(&site, &field); err != nil {
		http.Error(w, `{"error":"could not load the space"}`, http.StatusInternalServerError)
		return
	}
	if site == nil || field == nil {
		http.Error(w, `{"error":"no Jira estimate field is chosen for this space","reason":"noField"}`, http.StatusConflict)
		return
	}
	st, err := a.jira.Status(ctx, orgID, p.UserID)
	switch {
	case err != nil:
		http.Error(w, `{"error":"could not read the jira connection"}`, http.StatusInternalServerError)
		return
	case !st.Connected:
		writeJiraError(w, jira.ErrNotConnected)
		return
	case st.NeedsReconnect || !st.CanWrite:
		http.Error(w, `{"error":"reconnect Jira and allow Parley to write estimates","reason":"reconnectWrite","reconnect":true}`, http.StatusConflict)
		return
	case st.CloudID != *site:
		http.Error(w, `{"error":"your Jira connection is on a different site from this space's estimate field","reason":"wrongSite"}`, http.StatusConflict)
		return
	}

	type selectedStory struct {
		ID, Key string
	}
	rows, err := a.pool.Query(ctx, `select id::text, coalesce(case when jira_cloud_id = $3 then jira_key end, '')
		from stories where session_id = $1 and id::text = any($2) and removed_at is null order by position, id`, sess.ID, ids, *site)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load the stories")
		return
	}
	// Collect the full selection before dispatch so a partial query cannot write.
	selected, err := pgx.CollectRows(rows, pgx.RowToStructByPos[selectedStory])
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not load the stories")
		return
	}
	results := make([]jiraWriteResult, len(selected), len(items))
	target := jiraWriteTarget{Site: *site, Field: *field}
	ctx, cancel := context.WithTimeout(ctx, JiraWriteDeadline)
	defer cancel()
	write := func(story selectedStory) jiraWriteResult {
		return a.writeOne(ctx, orgID, p.UserID, sess.ID, st.GrantGeneration, target, items[story.ID])
	}

	var retryAfter *int
	for i := 0; i < len(selected); {
		story := selected[i]
		next := i + 1
		switch {
		case retryAfter != nil:
			results[i] = jiraWriteResult{StoryID: story.ID, Outcome: "try_again", RetryAfter: retryAfter}
		case ctx.Err() != nil:
			results[i] = jiraWriteResult{StoryID: story.ID, Outcome: "later", Reason: "time"}
		default:
			// Legacy refs can resolve to any issue. Only pair stories with
			// distinct stored keys, and wait for both before admitting more.
			var pair sync.WaitGroup
			if next < len(selected) && story.Key != "" && selected[next].Key != "" && story.Key != selected[next].Key {
				second := next
				pair.Go(func() { results[second] = write(selected[second]) })
				next++
			}
			results[i] = write(story)
			pair.Wait()
		}
		for _, result := range results[i:next] {
			if result.RetryAfter != nil && (retryAfter == nil || *result.RetryAfter > *retryAfter) {
				retryAfter = result.RetryAfter
			}
			delete(items, result.StoryID)
		}
		i = next
	}
	for _, id := range ids {
		if _, missing := items[id]; missing {
			results = append(results, jiraWriteResult{StoryID: id, Outcome: "refused", Reason: "no saved estimate"})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

const jiraWriteMembership = `exists (select 1 from members m where m.space_id = sp.id and m.user_id = se.facilitator_id)
	and exists (select 1 from org_members om where om.org_id = sp.org_id and om.user_id = se.facilitator_id and om.revoked_at is null)`

// The same predicate guards dispatch and both local writes.
const jiraWriteGuard = `s.id::text = $1 and s.session_id = $2 and s.ref = $3 and s.estimate = $4
	and s.content_revision = $5 and s.scope_revision = $6
	and s.jira_cloud_id is not distinct from $7 and s.jira_key is not distinct from $8
	and s.removed_at is null and not (` + jiraWriteReviewNeeded + `)
	and se.id = s.session_id and sp.id = se.space_id and sp.org_id = $9
	and sp.jira_cloud_id = $10 and sp.jira_estimate_field = $11
	and se.facilitator_id = $12 and ` + jiraWriteMembership

const jiraWriteGrant = `c.org_id = $9 and c.user_id = $12 and c.cloud_id = $10 and not c.needs_reconnect and c.grant_generation = $13`

func (a *app) writeOne(ctx context.Context, orgID, userID, sessionID, grantID string, target jiraWriteTarget, item jiraWriteItem) jiraWriteResult {
	out := func(outcome, reason string) jiraWriteResult {
		return jiraWriteResult{StoryID: item.StoryID, Outcome: outcome, Reason: reason, Key: target.Key, Site: target.Site, Field: target.Field}
	}
	changed := func() jiraWriteResult { return out("refused", "the story, Jira destination, or room access changed") }
	if item.Retry != nil && (item.Retry.Site != target.Site || item.Retry.Field != target.Field) {
		return changed()
	}
	if item.Review != nil && (item.Review.Site != target.Site || item.Review.Field != target.Field) {
		return changed()
	}
	var s jiraWriteStory
	var needsReview bool
	var scopes []string
	err := a.pool.QueryRow(ctx, `select s.jira_cloud_id, s.jira_key, c.scopes, `+jiraWriteReviewNeeded+`
		from stories s join sessions se on se.id = s.session_id join spaces sp on sp.id = se.space_id
		join jira_user_connections c on c.org_id = sp.org_id and c.user_id = se.facilitator_id
		where s.id::text = $1 and s.session_id = $2 and s.removed_at is null and s.ref = $3 and s.estimate = $4
		and s.content_revision = $5 and s.scope_revision = $6
		and sp.org_id = $7 and sp.jira_cloud_id = $8 and sp.jira_estimate_field = $9
		and se.facilitator_id = $10 and `+jiraWriteMembership+`
		and c.cloud_id = $8 and not c.needs_reconnect and c.grant_generation = $11`,
		item.StoryID, sessionID, *item.Ref, item.Estimate, item.ContentRevision, item.ScopeRevision, orgID, target.Site, target.Field, userID, grantID).
		Scan(&s.cloudID, &s.key, &scopes, &needsReview)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return changed()
	case err != nil:
		return out("try_again", "")
	case !jira.WriteCapable(scopes):
		return changed()
	case needsReview:
		return out("refused", "the estimate needs review")
	}
	v, isNumber := poker.CardValue(item.Estimate)
	if !isNumber {
		return out("refused", "not a number")
	}

	guard := []any{item.StoryID, sessionID, *item.Ref, item.Estimate, item.ContentRevision, item.ScopeRevision, s.cloudID, s.key, orgID, target.Site, target.Field, userID, grantID}
	if s.cloudID != nil && *s.cloudID != target.Site {
		return out("refused", "imported from a different Jira site")
	}
	legacy := s.cloudID == nil || s.key == nil
	var summary string
	if !legacy {
		target.Key = *s.key
	} else {
		ref := strings.ToUpper(*item.Ref)
		if !jira.KeyRE.MatchString(ref) {
			return out("refused", "not imported from Jira")
		}
		issue, err := a.jira.ResolveWriteIssue(ctx, orgID, userID, target.Site, ref)
		if err != nil {
			return jiraWriteFailed(item.StoryID, target, err)
		}
		target.Key, summary = issue.Key, issue.Summary
		if !jira.WritableKey(target.Key) {
			return out("refused", "not a Jira issue key")
		}
	}
	if item.Retry != nil && *item.Retry != target {
		return changed()
	}
	if item.Review != nil && item.Review.jiraWriteTarget != target {
		return changed()
	}
	if legacy && (item.Confirm == nil || *item.Confirm != target) {
		r := out("needs_confirm", "")
		r.Summary, r.Ref = jiraTitle(summary, target.Key), *item.Ref
		return r
	}
	if item.Confirm != nil && *item.Confirm != target {
		return changed()
	}
	tx, finish := a.tryJiraWriteLock(ctx, orgID, target)
	if tx == nil {
		return out("try_again", "Jira estimate writes are busy. Recheck before retrying.")
	}
	defer finish()
	if legacy {
		tag, err := a.pool.Exec(ctx, `update stories s set jira_cloud_id = $10, jira_key = $14,
			jira_last_sent = null, jira_write_baseline = null
			from sessions se, spaces sp, jira_user_connections c where `+jiraWriteGuard+` and `+jiraWriteGrant, append(guard, target.Key)...)
		if err != nil {
			return out("try_again", "")
		}
		if tag.RowsAffected() != 1 {
			return changed()
		}
		guard[6], guard[7] = target.Site, target.Key
	}

	var lastSent *float64
	err = tx.QueryRow(ctx, `select case when
		s.jira_write_baseline = jsonb_build_array(s.jira_cloud_id, s.jira_key, sp.jira_estimate_field, s.jira_last_sent)
		then s.jira_last_sent end, c.scopes
		from stories s, sessions se, spaces sp, jira_user_connections c where `+jiraWriteGuard+` and `+jiraWriteGrant,
		guard...).Scan(&lastSent, &scopes)
	if errors.Is(err, pgx.ErrNoRows) {
		return changed()
	}
	if err != nil {
		return out("try_again", "")
	}
	if !jira.WriteCapable(scopes) {
		return changed()
	}

	var checkErr error
	current := func() bool {
		var scopes []string
		checkErr = tx.QueryRow(ctx, `select c.scopes from stories s, sessions se, spaces sp, jira_user_connections c
			where `+jiraWriteGuard+` and `+jiraWriteGrant, guard...).Scan(&scopes)
		return checkErr == nil && jira.WriteCapable(scopes)
	}
	denied := func() jiraWriteResult {
		if checkErr != nil && !errors.Is(checkErr, pgx.ErrNoRows) {
			return out("try_again", "")
		}
		return changed()
	}
	dest := []any{orgID, target.Site, target.Key, target.Field}
	pending, err := loadJiraWriteAttempt(ctx, tx, dest)
	if err != nil {
		return out("try_again", "")
	}
	cur, err := a.jira.ReadNumber(ctx, orgID, userID, target.Site, target.Key, target.Field)
	if err != nil {
		return jiraWriteFailed(item.StoryID, target, err)
	}
	// Check before disclosing the read result, then again after any token refresh.
	if !current() {
		return denied()
	}
	if pending.id != "" {
		reconcile := func() jiraWriteResult {
			if err := finishJiraWriteAttempt(ctx, tx, dest, pending.id, jiraWriteAttempt{}); err != nil || tx.Commit(ctx) != nil {
				return out("try_again", "")
			}
			if *cur == v {
				return out("matched", "")
			}
			return out("refused", "Recheck the Jira issue before writing.")
		}
		if !pending.requiresReview && cur != nil && *cur == pending.desired {
			return reconcile()
		}
		reviewID := pending.reviewID(guard, cur)
		if reviewID == "" {
			return out("try_again", "")
		}
		if item.Review == nil || !sameJiraNumber(item.Review.observed, cur) || !hmac.Equal([]byte(item.Review.ID), []byte(reviewID)) {
			r := out("uncertain", "")
			r.Current, r.ReviewID = cur, reviewID
			return r
		}
		if cur != nil && *cur == v {
			return reconcile()
		}
	} else {
		if item.Review != nil {
			return out("refused", "the Jira write review changed; recheck the issue")
		}
		sameTarget := item.Replace == nil || item.Replace.jiraWriteTarget == target
		if cur == nil && item.Replace != nil {
			return out("refused", "the Jira destination or value changed; recheck the issue")
		}
		if cur != nil {
			if sameTarget && *cur == v {
				return out("matched", "")
			}
			approved := lastSent != nil && *cur == *lastSent
			if item.Replace != nil {
				approved = sameTarget && *item.Replace.Current == *cur
			}
			if !approved {
				r := out("conflict", "")
				r.Current = cur
				return r
			}
		}
	}

	var attemptID string
	var needsFreshReview bool
	beforePut := func() bool {
		if !current() {
			return false
		}
		if attemptID != "" {
			// A refreshed request needs a fresh review of an unresolved write.
			needsFreshReview = item.Review != nil
			return !needsFreshReview
		}
		attemptID, checkErr = a.startJiraWriteAttempt(ctx, dest, pending.id, v)
		return checkErr == nil && current()
	}
	// Jira applies its usual watcher notification policy.
	if err := a.jira.WriteNumber(ctx, orgID, userID, target.Site, target.Key, target.Field, v, beforePut); err != nil {
		uncertain := errors.Is(err, jira.ErrWriteUncertain)
		if attemptID != "" && !uncertain {
			if err := finishJiraWriteAttempt(ctx, tx, dest, attemptID, pending); err != nil || tx.Commit(ctx) != nil {
				return out("try_again", "Parley could not record the Jira write result. Recheck the issue.")
			}
		}
		if errors.Is(err, jira.ErrWriteChanged) {
			if needsFreshReview {
				return out("refused", "Jira refreshed the connection; recheck the issue")
			}
			return denied()
		}
		r := jiraWriteFailed(item.StoryID, target, err)
		if uncertain {
			r.Reason = "Jira may have kept the value. Recheck before writing again."
		}
		return r
	}
	verificationDenied := func() jiraWriteResult {
		return out("try_again", "Jira may have kept the value. The story, Jira destination, or access changed.")
	}
	if !current() {
		return verificationDenied()
	}
	back, err := a.jira.ReadNumber(ctx, orgID, userID, target.Site, target.Key, target.Field)
	if err != nil {
		r := jiraWriteFailed(item.StoryID, target, err)
		r.Outcome = "try_again"
		if r.Reason != "" {
			r.Reason = "Jira may have kept the value. " + r.Reason
		} else {
			r.Reason = "Jira may have kept the value. Parley could not verify it."
		}
		return r
	}
	if !current() {
		return verificationDenied()
	}
	if back == nil || *back != v {
		r := out("not_applied", "Jira did not keep the value")
		r.Current = back
		return r
	}
	tag, err := tx.Exec(ctx, `update stories s set jira_last_sent = $14,
		jira_write_baseline = jsonb_build_array(s.jira_cloud_id, s.jira_key, sp.jira_estimate_field, $14::double precision)
		from sessions se, spaces sp, jira_user_connections c where `+jiraWriteGuard+` and `+jiraWriteGrant, append(guard, v)...)
	if err == nil && tag.RowsAffected() == 1 {
		err = finishJiraWriteAttempt(ctx, tx, dest, attemptID, jiraWriteAttempt{})
		if err == nil {
			err = tx.Commit(ctx)
		}
	}
	if err != nil {
		slog.Error("jira write: last sent value not stored", "story_id", item.StoryID, "error", err)
		return out("try_again", "Jira kept the value. Parley could not save the result.")
	}
	if tag.RowsAffected() != 1 {
		return out("try_again", "Jira kept the value. The story, Jira destination, or room access changed.")
	}
	if cur != nil {
		return out("replaced", "")
	}
	return out("written", "")
}

// jiraWriteFailed names an upstream failure by its kind alone.
func jiraWriteFailed(storyID string, target jiraWriteTarget, err error) jiraWriteResult {
	r := jiraWriteResult{StoryID: storyID, Outcome: "refused"}
	var rl *jira.RateLimitedError
	switch {
	case errors.As(err, &rl):
		r.Outcome = "try_again"
		seconds := rl.Seconds
		if when, e := http.ParseTime(rl.RetryAfter); e == nil {
			seconds = int(max(0, (time.Until(when)+time.Second-1)/time.Second))
		}
		r.RetryAfter = &seconds
	case errors.Is(err, jira.ErrFieldRejected):
		r.Reason = "the field is not on this issue's edit screen"
	case errors.Is(err, jira.ErrIssueNotFound):
		r.Reason = "issue not found on your Jira site"
	case errors.Is(err, jira.ErrWriteIssueMoved):
		r.Reason = "the Jira issue moved; recheck the issue"
	case errors.Is(err, jira.ErrBadWrite):
		r.Reason = "not a Jira issue key"
	case errors.Is(err, jira.ErrAccessChanged):
		r.Reason = "Jira refused: your access changed, reconnect"
	case errors.Is(err, jira.ErrNeedsReconnect), errors.Is(err, jira.ErrUnauthorized):
		r.Reason = "reconnect Jira"
	case errors.Is(err, jira.ErrUnknownSite):
		r.Reason = "wrong Jira site"
	default:
		slog.Warn("jira write failed", "reason", err.Error())
		r.Outcome = "try_again"
	}
	if target.Key != "" {
		r.Key, r.Site, r.Field = target.Key, target.Site, target.Field
	}
	return r
}
