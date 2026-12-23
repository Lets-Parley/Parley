package jira

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/lets-parley/parley/internal/plugin"
)

// PageSize is the most issues one search answers with, and the most keys one
// import takes.
const PageSize = 50

// KeyRE is an issue key. Jira project keys allow underscores.
var KeyRE = regexp.MustCompile(`^[A-Z][A-Z0-9_]+-[1-9][0-9]*$`)

// FetchDeadline bounds the bulk lookup and fallback together, under the
// server's 30s write timeout. A variable so tests can shorten it.
var FetchDeadline = 20 * time.Second

var (
	// ErrTimeout means Jira was too slow to read the chosen keys in time.
	ErrTimeout = errors.New("jira took too long")
	// ErrIssueNotFound is one issue's 404: absent, or hidden from the caller.
	ErrIssueNotFound = errors.New("jira issue not found")
	// ErrSiteChanged means the selected site differs from the search site.
	ErrSiteChanged = errors.New("jira site changed")
)

// Issue is all Parley reads from Jira: the key and the summary.
type Issue struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
	// CloudID is the site the issue was read from; kept server-side.
	CloudID string `json:"-"`
	// Old keys resolved by an individual lookup are not missing.
	Aliases []string `json:"-"`
}

// RateLimitedError is Jira's 429. RetryAfter is its header, passed through;
// Seconds is that header parsed, 0 when it is absent or not a number.
type RateLimitedError struct {
	RetryAfter string
	Seconds    int
}

func (e *RateLimitedError) Error() string { return "jira rate limited the request" }

// Fetch checks a nonempty binding against the same site it uses for every
// Jira request. If Jira refuses the bulk query, each key is read on its own.
func (s *Store) Fetch(ctx context.Context, orgID, userID string, keys []string, binding string) ([]Issue, string, error) {
	pending := make(map[string]bool, len(keys))
	for _, k := range keys {
		if !KeyRE.MatchString(k) {
			return nil, "", ErrBadQuery
		}
		pending[k] = true
	}
	ctx, cancel := context.WithTimeout(ctx, FetchDeadline)
	defer cancel()
	token, cloudID, current, err := s.boundToken(ctx, orgID, userID, binding)
	if ctx.Err() != nil {
		return nil, "", ErrTimeout
	}
	if err != nil {
		return nil, "", err
	}
	jql := "key in (" + strings.Join(keys, ",") + ")"
	issues := make([]Issue, 0, len(keys))
	byKey := map[string]int{}
	seenPages := map[string]bool{}
	for page := ""; ; {
		found, next, err := s.search(ctx, token, cloudID, jql, page)
		if ctx.Err() != nil {
			return nil, "", ErrTimeout
		}
		if page == "" && errors.Is(err, ErrBadQuery) {
			break
		}
		if err != nil {
			return nil, "", err
		}
		for _, issue := range found {
			delete(pending, issue.Key)
			if _, seen := byKey[issue.Key]; !seen {
				byKey[issue.Key] = len(issues)
				issues = append(issues, issue)
			}
		}
		if next == "" || len(pending) == 0 {
			return issues, current, nil
		}
		if seenPages[next] {
			return nil, "", fmt.Errorf("%w: repeated jira page token", ErrUpstream)
		}
		seenPages[next] = true
		page = next
	}
	for _, k := range keys {
		resp, err := s.call(ctx, token, http.MethodGet, cloudID, "/rest/api/3/issue/"+k+"?fields=summary", nil)
		if ctx.Err() != nil {
			return nil, "", ErrTimeout
		}
		if errors.Is(err, ErrIssueNotFound) {
			continue // absent, or hidden from the caller: reported as missing
		}
		if err != nil {
			return nil, "", err
		}
		var one struct {
			Key    string `json:"key"`
			Fields struct {
				Summary string `json:"summary"`
			} `json:"fields"`
		}
		if json.Unmarshal(resp, &one) != nil {
			return nil, "", fmt.Errorf("%w: unreadable issue answer", ErrUpstream)
		}
		index, seen := byKey[one.Key]
		if !seen {
			index = len(issues)
			byKey[one.Key] = index
			issues = append(issues, Issue{Key: one.Key, Summary: one.Fields.Summary, CloudID: cloudID})
		}
		if k != one.Key {
			issues[index].Aliases = append(issues[index].Aliases, k)
		}
	}
	return issues, current, nil
}

// Search runs JQL as the caller and checks a nonempty binding before
// continuing a search. The query goes to Jira untouched.
func (s *Store) Search(ctx context.Context, orgID, userID, jql, pageToken, binding string) ([]Issue, string, string, error) {
	token, cloudID, current, err := s.boundToken(ctx, orgID, userID, binding)
	if err != nil {
		return nil, "", "", err
	}
	issues, next, err := s.search(ctx, token, cloudID, jql, pageToken)
	return issues, next, current, err
}

func (s *Store) boundToken(ctx context.Context, orgID, userID, binding string) (string, string, string, error) {
	token, cloudID, err := s.token(ctx, orgID, userID)
	if err != nil {
		return "", "", "", err
	}
	// Keep the cloud ID server-side and scope the binding to the caller's connection.
	current := fmt.Sprintf("%x", sha256.Sum256([]byte("jira-site|"+orgID+"|"+userID+"|"+cloudID)))
	if binding != "" && binding != current {
		return "", "", "", ErrSiteChanged
	}
	return token, cloudID, current, nil
}

func (s *Store) token(ctx context.Context, orgID, userID string) (string, string, error) {
	token, cloudID, err := s.AccessToken(ctx, orgID, userID)
	if err == nil && !ValidCloudID(cloudID) {
		err = ErrNotConnected
	}
	return token, cloudID, err
}

func (s *Store) search(ctx context.Context, token, cloudID, jql, pageToken string) ([]Issue, string, error) {
	body, _ := json.Marshal(map[string]any{
		"jql": jql, "fields": []string{"summary"}, "maxResults": PageSize,
		"nextPageToken": pageToken,
	})
	raw, err := s.call(ctx, token, http.MethodPost, cloudID, "/rest/api/3/search/jql", body)
	if err != nil {
		return nil, "", err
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
	if err := json.Unmarshal(raw, &out); err != nil {
		return nil, "", fmt.Errorf("%w: unreadable search answer", ErrUpstream)
	}
	issues := make([]Issue, 0, len(out.Issues))
	for _, i := range out.Issues {
		issues = append(issues, Issue{Key: i.Key, Summary: i.Fields.Summary, CloudID: cloudID})
	}
	return issues, out.NextPageToken, nil
}

// call sends one request to the chosen site. Bodies are never carried past
// here on failure: only the status says what happened.
func (s *Store) call(ctx context.Context, token, method, cloudID, path string, body []byte) ([]byte, error) {
	headers := map[string]string{"Authorization": "Bearer " + token, "Accept": "application/json"}
	if body != nil {
		headers["Content-Type"] = "application/json"
	}
	resp, err := s.fetch(ctx, plugin.FetchRequest{
		Method: method, URL: "https://api.atlassian.com/ex/jira/" + cloudID + path,
		Headers: headers, Body: body, NoRedirect: true,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: atlassian request failed", ErrUpstream)
	}
	switch resp.Status {
	case http.StatusOK:
		return resp.Body, nil
	case http.StatusUnauthorized:
		return nil, ErrNeedsReconnect
	case http.StatusNotFound:
		if method == http.MethodGet {
			return nil, ErrIssueNotFound
		}
		return nil, ErrAccessChanged
	case http.StatusForbidden:
		return nil, ErrAccessChanged
	case http.StatusTooManyRequests:
		return nil, rateLimited(resp)
	case http.StatusBadRequest:
		return nil, ErrBadQuery
	default:
		return nil, fmt.Errorf("%w: jira answered %d", ErrUpstream, resp.Status)
	}
}
