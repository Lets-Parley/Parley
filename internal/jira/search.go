package jira

import (
	"context"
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

// FetchDeadline bounds Fetch's per-key fallback, under the server's 30s
// write timeout. A variable so tests can shorten it.
var FetchDeadline = 20 * time.Second

var (
	// ErrTimeout means Jira was too slow to read the chosen keys in time.
	ErrTimeout = errors.New("jira took too long")
	// ErrIssueNotFound is one issue's 404: absent, or hidden from the caller.
	ErrIssueNotFound = errors.New("jira issue not found")
)

// Issue is all Parley reads from Jira: the key and the summary.
type Issue struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
	// CloudID is the site the issue was read from; kept server-side.
	CloudID string `json:"-"`
}

// RateLimitedError is Jira's 429. RetryAfter is its header, passed through;
// Seconds is that header parsed, 0 when it is absent or not a number.
type RateLimitedError struct {
	RetryAfter string
	Seconds    int
}

func (e *RateLimitedError) Error() string { return "jira rate limited the request" }

// Fetch re-reads the issues with the given keys, which must match KeyRE.
// If Jira refuses the batch (a key it does not have, or one the caller cannot
// see), each key is read on its own and the unreadable ones are left out.
func (s *Store) Fetch(ctx context.Context, orgID, userID string, keys []string) ([]Issue, error) {
	for _, k := range keys {
		if !KeyRE.MatchString(k) {
			return nil, ErrBadQuery
		}
	}
	token, cloudID, err := s.token(ctx, orgID, userID)
	if err != nil {
		return nil, err
	}
	issues, _, err := s.search(ctx, token, cloudID, "key in ("+strings.Join(keys, ",")+")", "")
	if !errors.Is(err, ErrBadQuery) {
		return issues, err
	}
	// One deadline for the whole fallback, under the server's write timeout,
	// so a slow Jira cannot outlive the response.
	ctx, cancel := context.WithTimeout(ctx, FetchDeadline)
	defer cancel()
	// ponytail: sequential, at most PageSize calls.
	issues = nil
	for _, k := range keys {
		resp, err := s.call(ctx, token, http.MethodGet, cloudID, "/rest/api/3/issue/"+k+"?fields=summary", nil)
		if errors.Is(err, ErrIssueNotFound) {
			continue // absent, or hidden from the caller: reported as missing
		}
		if ctx.Err() != nil {
			return nil, ErrTimeout
		}
		if err != nil {
			return nil, err
		}
		var one struct {
			Key    string `json:"key"`
			Fields struct {
				Summary string `json:"summary"`
			} `json:"fields"`
		}
		if json.Unmarshal(resp, &one) != nil {
			return nil, fmt.Errorf("%w: unreadable issue answer", ErrUpstream)
		}
		issues = append(issues, Issue{Key: one.Key, Summary: one.Fields.Summary, CloudID: cloudID})
	}
	return issues, nil
}

// Search runs jql as the caller, so Jira enforces their permissions. The
// query goes to Jira untouched.
func (s *Store) Search(ctx context.Context, orgID, userID, jql, pageToken string) ([]Issue, string, error) {
	token, cloudID, err := s.token(ctx, orgID, userID)
	if err != nil {
		return nil, "", err
	}
	return s.search(ctx, token, cloudID, jql, pageToken)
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
