package jira

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"github.com/lets-parley/parley/internal/plugin"
)

// PageSize is the most issues one search answers with, and the most keys one
// import takes.
const PageSize = 50

// KeyRE is an issue key. Jira project keys allow underscores.
var KeyRE = regexp.MustCompile(`^[A-Z][A-Z0-9_]+-[1-9][0-9]*$`)

// Issue is all Parley reads from Jira: the key and the summary.
type Issue struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
}

// RateLimitedError is Jira's 429. RetryAfter is its header, passed through.
type RateLimitedError struct{ RetryAfter string }

func (e *RateLimitedError) Error() string { return "jira rate limited the request" }

// Fetch re-reads the issues with the given keys, which must match KeyRE.
func (s *Store) Fetch(ctx context.Context, orgID, userID string, keys []string) ([]Issue, error) {
	for _, k := range keys {
		if !KeyRE.MatchString(k) {
			return nil, ErrBadQuery
		}
	}
	issues, _, err := s.Search(ctx, orgID, userID, "key in ("+strings.Join(keys, ",")+")", "")
	return issues, err
}

// Search runs jql as the caller, so Jira enforces their permissions. The
// query goes to Jira untouched.
func (s *Store) Search(ctx context.Context, orgID, userID, jql, pageToken string) ([]Issue, string, error) {
	token, cloudID, err := s.AccessToken(ctx, orgID, userID)
	if err != nil {
		return nil, "", err
	}
	if !ValidCloudID(cloudID) {
		return nil, "", ErrNotConnected
	}
	body, _ := json.Marshal(map[string]any{
		"jql": jql, "fields": []string{"summary"}, "maxResults": PageSize,
		"nextPageToken": pageToken,
	})
	resp, err := s.fetch(ctx, plugin.FetchRequest{
		Method: http.MethodPost, URL: "https://api.atlassian.com/ex/jira/" + cloudID + "/rest/api/3/search/jql",
		Headers: map[string]string{"Authorization": "Bearer " + token, "Content-Type": "application/json", "Accept": "application/json"},
		Body:    body, NoRedirect: true,
	})
	if err != nil {
		return nil, "", fmt.Errorf("%w: atlassian request failed", ErrUpstream)
	}
	// Bodies are never carried past here: only the status says what happened.
	switch resp.Status {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return nil, "", ErrNeedsReconnect
	case http.StatusTooManyRequests:
		return nil, "", &RateLimitedError{RetryAfter: resp.Headers["retry-after"]}
	case http.StatusBadRequest:
		return nil, "", ErrBadQuery
	default:
		return nil, "", fmt.Errorf("%w: search answered %d", ErrUpstream, resp.Status)
	}
	var out struct {
		Issues []struct {
			Key    string `json:"key"`
			Fields struct {
				Summary string `json:"summary"`
			} `json:"fields"`
		} `json:"issues"`
		NextPageToken string `json:"nextPageToken"`
	}
	if err := json.Unmarshal(resp.Body, &out); err != nil {
		return nil, "", fmt.Errorf("%w: unreadable search answer", ErrUpstream)
	}
	issues := make([]Issue, 0, len(out.Issues))
	for _, i := range out.Issues {
		issues = append(issues, Issue{Key: i.Key, Summary: i.Fields.Summary})
	}
	return issues, out.NextPageToken, nil
}
