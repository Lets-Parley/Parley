package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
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

type jiraWriteItem struct {
	StoryID         string                `json:"storyId"`
	Ref             *string               `json:"ref"`
	Estimate        string                `json:"estimate"`
	ContentRevision int64                 `json:"contentRevision"`
	ScopeRevision   int64                 `json:"scopeRevision"`
	Confirm         *jiraWriteTarget      `json:"confirm"`
	Replace         *jiraWriteReplacement `json:"replace"`
	Retry           *jiraWriteTarget      `json:"retry"`
}

type jiraWriteStory struct {
	cloudID, key *string
	lastSent     *float64
}

// Keep this eligibility rule aligned with poker's estimateNeedsReview state.
const jiraWriteReviewNeeded = `(s.parent_id is not null or s.split_revision > 0) and s.accepted_scope_revision is distinct from s.scope_revision`

// handleJiraWrite writes saved estimates to the space's chosen number field,
// as the facilitator, one story at a time. Every gate is checked here: the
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
			(item.Retry != nil && !item.Retry.complete()) {
			writeError(w, http.StatusBadRequest, "each item needs a unique storyId, ref, estimate, and at most one complete confirmation, replacement, or retry")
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

	// Read the selection as one row so a partial query cannot dispatch writes.
	var selected []string
	if err := a.pool.QueryRow(ctx, `select coalesce(array_agg(id::text order by position, id), '{}')
		from stories where session_id = $1 and id::text = any($2) and removed_at is null`, sess.ID, ids).Scan(&selected); err != nil {
		writeError(w, http.StatusInternalServerError, "could not load the stories")
		return
	}
	results := make([]jiraWriteResult, 0, len(items))
	target := jiraWriteTarget{Site: *site, Field: *field}
	ctx, cancel := context.WithTimeout(ctx, JiraWriteDeadline)
	defer cancel()
	var retryAfter *int
	for _, id := range selected {
		var result jiraWriteResult
		switch {
		case retryAfter != nil:
			result = jiraWriteResult{StoryID: id, Outcome: "try_again", RetryAfter: retryAfter}
		case ctx.Err() != nil:
			result = jiraWriteResult{StoryID: id, Outcome: "later", Reason: "time"}
		default:
			result = a.writeOne(ctx, orgID, p.UserID, sess.ID, target, items[id])
			retryAfter = result.RetryAfter
		}
		results = append(results, result)
		delete(items, id)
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

func (a *app) writeOne(ctx context.Context, orgID, userID, sessionID string, target jiraWriteTarget, item jiraWriteItem) jiraWriteResult {
	out := func(outcome, reason string) jiraWriteResult {
		return jiraWriteResult{StoryID: item.StoryID, Outcome: outcome, Reason: reason, Key: target.Key, Site: target.Site, Field: target.Field}
	}
	changed := func() jiraWriteResult { return out("refused", "the story, Jira destination, or room access changed") }
	if item.Retry != nil && (item.Retry.Site != target.Site || item.Retry.Field != target.Field) {
		return changed()
	}
	var s jiraWriteStory
	var needsReview bool
	err := a.pool.QueryRow(ctx, `select s.jira_cloud_id, s.jira_key, case when
		s.jira_write_baseline = jsonb_build_array(s.jira_cloud_id, s.jira_key, sp.jira_estimate_field, s.jira_last_sent)
		then s.jira_last_sent end,
		`+jiraWriteReviewNeeded+`
		from stories s join sessions se on se.id = s.session_id join spaces sp on sp.id = se.space_id
		where s.id::text = $1 and s.session_id = $2 and s.removed_at is null and s.ref = $3 and s.estimate = $4
		and s.content_revision = $5 and s.scope_revision = $6
		and sp.org_id = $7 and sp.jira_cloud_id = $8 and sp.jira_estimate_field = $9
		and se.facilitator_id = $10 and `+jiraWriteMembership,
		item.StoryID, sessionID, *item.Ref, item.Estimate, item.ContentRevision, item.ScopeRevision, orgID, target.Site, target.Field, userID).
		Scan(&s.cloudID, &s.key, &s.lastSent, &needsReview)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return changed()
	case err != nil:
		return out("try_again", "")
	case needsReview:
		return out("refused", "the estimate needs review")
	}
	v, isNumber := poker.CardValue(item.Estimate)
	if !isNumber {
		return out("refused", "not a number")
	}

	guard := []any{item.StoryID, sessionID, *item.Ref, item.Estimate, item.ContentRevision, item.ScopeRevision, s.cloudID, s.key, orgID, target.Site, target.Field, userID}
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
	if legacy {
		if item.Confirm == nil || *item.Confirm != target {
			r := out("needs_confirm", "")
			r.Summary, r.Ref = jiraTitle(summary, target.Key), *item.Ref
			return r
		}
		tag, err := a.pool.Exec(ctx, `update stories s set jira_cloud_id = $10, jira_key = $13,
			jira_last_sent = null, jira_write_baseline = null
			from sessions se, spaces sp where `+jiraWriteGuard, append(guard, target.Key)...)
		if err != nil {
			return out("try_again", "")
		}
		if tag.RowsAffected() != 1 {
			return changed()
		}
		guard[6], guard[7], s.lastSent = target.Site, target.Key, nil
	} else if item.Confirm != nil && *item.Confirm != target {
		return changed()
	}

	cur, err := a.jira.ReadNumber(ctx, orgID, userID, target.Site, target.Key, target.Field)
	if err != nil {
		return jiraWriteFailed(item.StoryID, target, err)
	}
	var checkErr error
	current := func() bool {
		var ok bool
		checkErr = a.pool.QueryRow(ctx, `select exists (select 1 from stories s, sessions se, spaces sp where `+jiraWriteGuard+`)`, guard...).Scan(&ok)
		return checkErr == nil && ok
	}
	denied := func() jiraWriteResult {
		if checkErr != nil {
			return out("try_again", "")
		}
		return changed()
	}
	// Check before disclosing the read result, then again after any token refresh.
	if !current() {
		return denied()
	}
	sameTarget := item.Replace == nil || item.Replace.jiraWriteTarget == target
	if cur == nil && item.Replace != nil {
		return out("refused", "the Jira destination or value changed; recheck the issue")
	}
	if cur != nil {
		if sameTarget && *cur == v {
			return out("matched", "")
		}
		approved := s.lastSent != nil && *cur == *s.lastSent
		if item.Replace != nil {
			approved = sameTarget && *item.Replace.Current == *cur
		}
		if !approved {
			r := out("conflict", "")
			r.Current = cur
			return r
		}
	}

	// Jira applies its usual watcher notification policy.
	if err := a.jira.WriteNumber(ctx, orgID, userID, target.Site, target.Key, target.Field, v, current); err != nil {
		if errors.Is(err, jira.ErrWriteChanged) {
			return denied()
		}
		r := jiraWriteFailed(item.StoryID, target, err)
		if r.Outcome == "try_again" && r.RetryAfter == nil {
			r.Reason = "Jira may have kept the value. Recheck before writing again."
		}
		return r
	}
	back, err := a.jira.ReadNumber(ctx, orgID, userID, target.Site, target.Key, target.Field)
	if err != nil {
		r := jiraWriteFailed(item.StoryID, target, err)
		r.Outcome = "try_again"
		if r.Reason != "" {
			r.Reason = "Jira may have kept the value. " + r.Reason
		} else if r.RetryAfter == nil {
			r.Reason = "Jira may have kept the value. Parley could not verify it."
		}
		return r
	}
	if back == nil || *back != v {
		r := out("not_applied", "Jira did not keep the value")
		r.Current = back
		return r
	}
	tag, err := a.pool.Exec(ctx, `update stories s set jira_last_sent = $13,
		jira_write_baseline = jsonb_build_array(s.jira_cloud_id, s.jira_key, sp.jira_estimate_field, $13::double precision)
		from sessions se, spaces sp where `+jiraWriteGuard, append(guard, v)...)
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
