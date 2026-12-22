package jira

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"regexp"
	"strconv"

	"github.com/lets-parley/parley/internal/plugin"
)

var (
	ErrWriteChanged = errors.New("jira write no longer authorized")
	// ErrWriteUncertain means Jira gave no definitive result for a PUT attempt.
	ErrWriteUncertain = errors.New("jira write result uncertain")
	// ErrWriteIssueMoved reports that the number read resolved a different Jira key.
	ErrWriteIssueMoved = errors.New("jira issue key changed")
	// ErrFieldRejected is Jira's 400 to a field read or write: the field is
	// not on the issue's screen, or not a number.
	ErrFieldRejected = errors.New("jira refused the field")
	// ErrUnauthorized is a 401 that a fresh access token did not cure.
	ErrUnauthorized = errors.New("jira refused the access token")
	// ErrBadWrite is input refused before anything is sent.
	ErrBadWrite = errors.New("not a jira issue key, number field, or finite number")
)

var (
	// writeKeyRE is stricter than KeyRE: no underscores in what we write to.
	writeKeyRE = regexp.MustCompile(`^[A-Z][A-Z0-9]+-[1-9][0-9]*$`)
	fieldRE    = regexp.MustCompile(`^customfield_[0-9]+$`)
)

// WritableKey reports whether key is one Parley may write to.
func WritableKey(key string) bool { return writeKeyRE.MatchString(key) }

// Field is one number-typed custom field on a site.
type Field struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ResolveWriteIssue reads the issue Jira currently names for a legacy ref.
func (s *Store) ResolveWriteIssue(ctx context.Context, orgID, userID, cloudID, ref string) (Issue, error) {
	if !ValidCloudID(cloudID) || !KeyRE.MatchString(ref) {
		return Issue{}, ErrBadWrite
	}
	raw, err := s.jira(ctx, orgID, userID, cloudID, http.MethodGet, "/rest/api/3/issue/"+ref+"?fields=summary", nil, nil)
	if err != nil {
		return Issue{}, err
	}
	var out struct {
		Key    string `json:"key"`
		Fields struct {
			Summary string `json:"summary"`
		} `json:"fields"`
	}
	if json.Unmarshal(raw, &out) != nil {
		return Issue{}, fmt.Errorf("%w: unreadable issue answer", ErrUpstream)
	}
	return Issue{Key: out.Key, Summary: out.Fields.Summary, CloudID: cloudID}, nil
}

// WriteNumber sets one number field on one issue as the person, on the site
// their connection has chosen. It sends only PUT /rest/api/3/issue/{key}
// with {"fields":{"<field>":<v>}}; nothing here takes a method or a path.
func (s *Store) WriteNumber(ctx context.Context, orgID, userID, cloudID, issueKey, fieldID string, v float64, beforePut func() bool) error {
	if !ValidCloudID(cloudID) || !writeKeyRE.MatchString(issueKey) || !fieldRE.MatchString(fieldID) || math.IsNaN(v) || math.IsInf(v, 0) {
		return ErrBadWrite
	}
	body, err := json.Marshal(map[string]map[string]float64{"fields": {fieldID: v}})
	if err != nil {
		return ErrBadWrite
	}
	_, err = s.jira(ctx, orgID, userID, cloudID, http.MethodPut, "/rest/api/3/issue/"+issueKey, body, beforePut)
	return err
}

// ReadNumber reads one number field from one issue: nil when it is empty.
func (s *Store) ReadNumber(ctx context.Context, orgID, userID, cloudID, issueKey, fieldID string) (*float64, error) {
	if !ValidCloudID(cloudID) || !writeKeyRE.MatchString(issueKey) || !fieldRE.MatchString(fieldID) {
		return nil, ErrBadWrite
	}
	raw, err := s.jira(ctx, orgID, userID, cloudID, http.MethodGet, "/rest/api/3/issue/"+issueKey+"?fields="+fieldID, nil, nil)
	if err != nil {
		return nil, err
	}
	var out struct {
		Key    string              `json:"key"`
		Fields map[string]*float64 `json:"fields"`
	}
	if json.Unmarshal(raw, &out) != nil || out.Key == "" {
		return nil, fmt.Errorf("%w: unreadable issue answer", ErrUpstream)
	}
	if out.Key != issueKey {
		return nil, ErrWriteIssueMoved
	}
	v, present := out.Fields[fieldID]
	if !present {
		return nil, fmt.Errorf("%w: number field missing from issue answer", ErrUpstream)
	}
	return v, nil
}

// NumberFields lists the site's custom fields whose schema type is number.
func (s *Store) NumberFields(ctx context.Context, orgID, userID, cloudID string) ([]Field, error) {
	if !ValidCloudID(cloudID) {
		return nil, ErrUnknownSite
	}
	raw, err := s.jira(ctx, orgID, userID, cloudID, http.MethodGet, "/rest/api/3/field", nil, nil)
	if errors.Is(err, ErrIssueNotFound) {
		return nil, ErrAccessChanged // no issue here: the site itself is gone from view
	}
	if err != nil {
		return nil, err
	}
	var all []struct {
		Field
		Custom bool `json:"custom"`
		Schema struct {
			Type string `json:"type"`
		} `json:"schema"`
	}
	if json.Unmarshal(raw, &all) != nil {
		return nil, fmt.Errorf("%w: unreadable field answer", ErrUpstream)
	}
	fields := []Field{}
	for _, f := range all {
		if f.Custom && f.Schema.Type == "number" && fieldRE.MatchString(f.ID) {
			fields = append(fields, f.Field)
		}
	}
	return fields, nil
}

// jira sends one request to cloudID, which must be the connection's chosen
// site. Callers pass literal methods and paths built from validated input.
// A 401 forces one refresh and one retry. Bodies never leave here on failure.
func (s *Store) jira(ctx context.Context, orgID, userID, cloudID, method, path string, body []byte, beforePut func() bool) ([]byte, error) {
	token, chosen, err := s.token(ctx, orgID, userID)
	if err != nil {
		return nil, err
	}
	if cloudID != chosen {
		return nil, ErrUnknownSite
	}
	for retried := false; ; retried = true {
		headers := map[string]string{"Authorization": "Bearer " + token, "Accept": "application/json"}
		if body != nil {
			headers["Content-Type"] = "application/json"
		}
		// Refresh can outlive the caller's authority or change the destination.
		if method == http.MethodPut && (beforePut == nil || !beforePut()) {
			return nil, ErrWriteChanged
		}
		resp, err := s.fetch(ctx, plugin.FetchRequest{Method: method, URL: "https://api.atlassian.com/ex/jira/" + cloudID + path,
			Headers: headers, Body: body, NoRedirect: true})
		if err != nil {
			if method == http.MethodPut {
				return nil, fmt.Errorf("%w: %w: atlassian request failed", ErrUpstream, ErrWriteUncertain)
			}
			return nil, fmt.Errorf("%w: atlassian request failed", ErrUpstream)
		}
		switch resp.Status {
		case http.StatusOK, http.StatusNoContent:
			return resp.Body, nil
		case http.StatusUnauthorized:
			if retried {
				return nil, ErrUnauthorized
			}
			if token, chosen, err = s.accessToken(ctx, orgID, userID, true); err != nil {
				return nil, err
			}
			if chosen != cloudID {
				return nil, ErrUnknownSite
			}
		case http.StatusForbidden:
			return nil, ErrAccessChanged
		case http.StatusNotFound:
			return nil, ErrIssueNotFound
		case http.StatusBadRequest:
			return nil, ErrFieldRejected
		case http.StatusTooManyRequests:
			return nil, rateLimited(resp)
		default:
			if method == http.MethodPut {
				return nil, fmt.Errorf("%w: %w: jira answered %d", ErrUpstream, ErrWriteUncertain, resp.Status)
			}
			return nil, fmt.Errorf("%w: jira answered %d", ErrUpstream, resp.Status)
		}
	}
}

func rateLimited(resp *plugin.FetchResponse) *RateLimitedError {
	ra := resp.Headers["retry-after"]
	n, err := strconv.Atoi(ra)
	if err != nil || n < 0 {
		n = 0
	}
	return &RateLimitedError{RetryAfter: ra, Seconds: n}
}
