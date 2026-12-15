package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/poker"
)

// jiraWriteResult is one story's outcome. Jira's bodies never appear here.
type jiraWriteResult struct {
	StoryID string   `json:"storyId"`
	Outcome string   `json:"outcome"` // written, replaced, conflict, needs_confirm, refused, try_again, not_applied
	Current *float64 `json:"current,omitempty"`
	Key     string   `json:"key,omitempty"`
	Summary string   `json:"summary,omitempty"`
	Reason  string   `json:"reason,omitempty"`
}

type jiraWriteStory struct {
	id, ref      string
	estimate     *string
	cloudID, key *string
	lastSent     *float64
}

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
		StoryIDs []string `json:"storyIds"`
		All      bool     `json:"all"`
		Replace  []string `json:"replace"`
		Confirm  []struct {
			StoryID string `json:"storyId"`
			Key     string `json:"key"`
		} `json:"confirm"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if body.All == (len(body.StoryIDs) > 0) || len(body.StoryIDs) > jira.PageSize {
		http.Error(w, `{"error":"give between 1 and 50 storyIds, or all"}`, http.StatusBadRequest)
		return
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

	rows, err := a.pool.Query(ctx, `select id::text, ref, estimate, jira_cloud_id, jira_key, jira_last_sent from stories
		where session_id = $1 and removed_at is null and estimate is not null and ($2 or id::text = any($3))
		order by position, id`, sess.ID, body.All, body.StoryIDs)
	if err != nil {
		http.Error(w, `{"error":"could not load the stories"}`, http.StatusInternalServerError)
		return
	}
	var stories []jiraWriteStory
	for rows.Next() {
		var s jiraWriteStory
		if err := rows.Scan(&s.id, &s.ref, &s.estimate, &s.cloudID, &s.key, &s.lastSent); err != nil {
			rows.Close()
			http.Error(w, `{"error":"could not load the stories"}`, http.StatusInternalServerError)
			return
		}
		stories = append(stories, s)
	}
	rows.Close()
	results := []jiraWriteResult{}
	for _, id := range body.StoryIDs {
		if !slices.ContainsFunc(stories, func(s jiraWriteStory) bool { return s.id == id }) {
			results = append(results, jiraWriteResult{StoryID: id, Outcome: "refused", Reason: "no saved estimate"})
		}
	}
	confirmed := map[string]string{}
	for _, c := range body.Confirm {
		confirmed[c.StoryID] = c.Key
	}
	stop := false
	for i, s := range stories {
		// Sequential and synchronous, at most 50 per request; the rest
		// of an "all" answer try_again so the caller sends them next.
		if stop || i >= jira.PageSize {
			results = append(results, jiraWriteResult{StoryID: s.id, Outcome: "try_again"})
			continue
		}
		res := a.writeOne(ctx, orgID, p.UserID, *site, *field, s, confirmed[s.id], slices.Contains(body.Replace, s.id))
		var rl *jira.RateLimitedError
		if errors.As(res.err, &rl) {
			stop = true
		}
		results = append(results, res.jiraWriteResult)
	}
	writeJSON(w, http.StatusOK, map[string]any{"results": results})
}

type jiraWriteOutcome struct {
	jiraWriteResult
	err error
}

func (a *app) writeOne(ctx context.Context, orgID, userID, site, field string, s jiraWriteStory, confirmKey string, replace bool) jiraWriteOutcome {
	out := func(outcome, reason string) jiraWriteOutcome {
		return jiraWriteOutcome{jiraWriteResult: jiraWriteResult{StoryID: s.id, Outcome: outcome, Reason: reason}}
	}
	v, isNumber := poker.CardValue(*s.estimate)
	if !isNumber {
		return out("refused", "not a number")
	}
	key := ""
	switch {
	case s.cloudID != nil && *s.cloudID != site:
		return out("refused", "imported from a different Jira site")
	case s.cloudID != nil && s.key != nil:
		key = *s.key
	case !jira.KeyRE.MatchString(s.ref):
		return out("refused", "not imported from Jira")
	case confirmKey == s.ref:
		// Confirmed: the story is stamped as this issue on this site, then written.
		if _, err := a.pool.Exec(ctx, "update stories set jira_cloud_id = $2, jira_key = $3 where id = $1 and jira_cloud_id is null", s.id, site, s.ref); err != nil {
			return out("try_again", "")
		}
		key = s.ref
	default:
		issues, err := a.jira.Fetch(ctx, orgID, userID, []string{s.ref})
		if err != nil {
			return jiraWriteFailed(s.id, err)
		}
		if len(issues) == 0 {
			return out("refused", "issue not found on your Jira site")
		}
		r := out("needs_confirm", "")
		r.Key, r.Summary = issues[0].Key, jiraTitle(issues[0].Summary, issues[0].Key)
		return r
	}
	cur, err := a.jira.ReadNumber(ctx, orgID, userID, site, key, field)
	if err != nil {
		return jiraWriteFailed(s.id, err)
	}
	changes := cur != nil && *cur != v
	if changes && (s.lastSent == nil || *cur != *s.lastSent) && !replace {
		r := out("conflict", "")
		r.Current, r.Key = cur, key
		return r
	}
	// notifyUsers is not sent: the issue's watchers get Jira's usual email.
	if err := a.jira.WriteNumber(ctx, orgID, userID, site, key, field, v); err != nil {
		return jiraWriteFailed(s.id, err)
	}
	if _, err := a.pool.Exec(ctx, "update stories set jira_last_sent = $2 where id = $1", s.id, v); err != nil {
		slog.Error("jira write: last sent value not stored", "story_id", s.id, "error", err)
	}
	back, err := a.jira.ReadNumber(ctx, orgID, userID, site, key, field)
	if err != nil || back == nil || *back != v {
		r := out("not_applied", "Jira did not keep the value")
		r.Current = back
		return r
	}
	if changes {
		return out("replaced", "")
	}
	return out("written", "")
}

// jiraWriteFailed names an upstream failure by its kind alone.
func jiraWriteFailed(storyID string, err error) jiraWriteOutcome {
	r := jiraWriteOutcome{jiraWriteResult: jiraWriteResult{StoryID: storyID, Outcome: "refused"}, err: err}
	var rl *jira.RateLimitedError
	switch {
	case errors.As(err, &rl):
		r.Outcome = "try_again"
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
	return r
}
