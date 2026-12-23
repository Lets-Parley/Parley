package jira

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/plugin"
)

const site2 = "33333333-3333-4333-8333-333333333333"

func grant(t *testing.T, s *Store, orgID, userID string) (gen, grantGen string, scopes []string, cloudID *string) {
	t.Helper()
	if err := s.Pool.QueryRow(context.Background(), `select generation::text, grant_generation::text, scopes, cloud_id
		from jira_user_connections where org_id = $1 and user_id = $2`, orgID, userID).Scan(&gen, &grantGen, &scopes, &cloudID); err != nil {
		t.Fatal(err)
	}
	return
}

// A refresh rotates generation but keeps grant_generation; a reconnect
// replaces it. A refresh can retain or narrow estimate write access.
func TestGrantGenerationOnlyMovesOnConnect(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	fake.Scope = "read:jira-work write:issue:jira offline_access"
	if err := s.Connect(ctx, orgID, userID, "c", TierWrite); err != nil {
		t.Fatal(err)
	}
	gen1, grant1, scopes, _ := grant(t, s, orgID, userID)
	connectionRevision := func(rawGrant string) string {
		t.Helper()
		status, err := s.Status(ctx, orgID, userID)
		if err != nil {
			t.Fatal(err)
		}
		payload, err := json.Marshal(status)
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(payload), rawGrant) {
			t.Fatal("status exposed raw grant generation")
		}
		var response struct {
			ConnectionRevision string `json:"connectionRevision"`
		}
		if err := json.Unmarshal(payload, &response); err != nil {
			t.Fatal(err)
		}
		if response.ConnectionRevision == "" {
			t.Fatal("status omitted connection revision")
		}
		return response.ConnectionRevision
	}
	revision1 := connectionRevision(grant1)
	if !slices.Equal(scopes, []string{"read:jira-work", "write:issue:jira", "offline_access"}) {
		t.Fatalf("scopes = %v", scopes)
	}
	expire(t, s, orgID, userID)
	if _, _, err := s.AccessToken(ctx, orgID, userID); err != nil {
		t.Fatal(err)
	}
	gen2, grant2, scopes, _ := grant(t, s, orgID, userID)
	if gen2 == gen1 || grant2 != grant1 {
		t.Fatalf("refresh: generation %s→%s, grant %s→%s", gen1, gen2, grant1, grant2)
	}
	if connectionRevision(grant2) != revision1 {
		t.Fatal("refresh changed connection revision")
	}
	if !WriteCapable(scopes) {
		t.Fatalf("refresh did not record scopes: %v", scopes)
	}
	// Atlassian may omit scope on a refresh: the stored scopes stay.
	expire(t, s, orgID, userID)
	fake.Scope = nil
	if _, _, err := s.AccessToken(ctx, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if _, _, scopes, _ = grant(t, s, orgID, userID); !WriteCapable(scopes) {
		t.Fatalf("empty scope dropped scopes: %v", scopes)
	}
	// A narrower grant replaces them.
	expire(t, s, orgID, userID)
	fake.Scope = "read:jira-work offline_access"
	if _, _, err := s.AccessToken(ctx, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if _, grant2b, scopes, _ := grant(t, s, orgID, userID); WriteCapable(scopes) || grant2b != grant1 {
		t.Fatalf("narrowed refresh: %v %s", scopes, grant2b)
	}
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	_, grant3, _, _ := grant(t, s, orgID, userID)
	if grant3 == grant2 {
		t.Fatal("reconnect kept grant_generation")
	}
	if connectionRevision(grant3) == revision1 {
		t.Fatal("reconnect kept connection revision")
	}
}

func TestRefreshCannotEnableEstimateWrite(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	refresh := func(scope any) bool {
		t.Helper()
		fake.Scope = scope
		expire(t, s, orgID, userID)
		if _, _, err := s.AccessToken(ctx, orgID, userID); err != nil {
			t.Fatal(err)
		}
		st, err := s.Status(ctx, orgID, userID)
		if err != nil || !st.Connected || st.NeedsReconnect {
			t.Fatalf("status after refresh: %+v, %v", st, err)
		}
		return st.CanWrite
	}
	const writeScopes = "read:jira-work write:issue:jira offline_access"
	if refresh(writeScopes) {
		t.Error("refresh enabled estimate writes on the read grant")
	}
	if err := s.Connect(ctx, orgID, userID, "c", TierWrite); err != nil {
		t.Fatal(err)
	}
	if !refresh(nil) {
		t.Fatal("refresh without scopes lost estimate write access")
	}
	if refresh("read:jira-work offline_access") {
		t.Error("refresh retained estimate write access that Jira withdrew")
	}
	if refresh(writeScopes) {
		t.Error("refresh restored estimate write access after it was withdrawn")
	}
}

func TestRefreshWithUnusableScopesDropsEstimateWrite(t *testing.T) {
	for name, scope := range map[string]any{"empty": "", "whitespace": " \t ", "number": 12, "null": json.RawMessage("null")} {
		t.Run(name, func(t *testing.T) {
			s, fake, orgID, userID := fixture(t)
			ctx := context.Background()
			fake.Scope = "read:jira-work write:issue:jira offline_access"
			if err := s.Connect(ctx, orgID, userID, "c", TierWrite); err != nil {
				t.Fatal(err)
			}
			fake.Scope = scope
			expire(t, s, orgID, userID)
			if token, _, err := s.AccessToken(ctx, orgID, userID); err != nil || token != "access-2" {
				t.Fatalf("refresh: token = %q, err = %v", token, err)
			}
			st, err := s.Status(ctx, orgID, userID)
			if err != nil || !st.Connected || st.CanWrite || st.NeedsReconnect {
				t.Errorf("status after unusable scopes: %+v, %v", st, err)
			}
			fake.Scope = nil
			expire(t, s, orgID, userID)
			if token, _, err := s.AccessToken(ctx, orgID, userID); err != nil || token != "access-3" {
				t.Fatalf("refresh with rotated token: token = %q, err = %v", token, err)
			}
		})
	}
}

func TestWriteCapable(t *testing.T) {
	for _, c := range []struct {
		scopes string
		want   bool
	}{
		{"read:jira-work offline_access", false},
		{"read:jira-work write:issue:jira offline_access", true},
		{"write:issue:jira", false},
		{"read:jira-work write:issue:jira", true},
		{"read:jira-work write:jira-work write:issue:jira offline_access", false},
		{"read:jira-work write:issue:jira delete:issue:jira", false},
		{"write:jira-work", false},
		{"", false},
	} {
		if got := WriteCapable(parseScopes(c.scopes)); got != c.want {
			t.Errorf("%q: %v", c.scopes, got)
		}
	}
}

// The tier picks the consent scopes; the read tier is today's.
func TestAuthCodeURLTier(t *testing.T) {
	s, _, _, _ := fixture(t)
	for tier, want := range map[string]string{TierRead: "read:jira-work offline_access", TierWrite: "read:jira-work write:issue:jira offline_access", "bogus": "read:jira-work offline_access"} {
		u, _ := url.Parse(s.AuthCodeURL("st", tier))
		if got := u.Query().Get("scope"); got != want {
			t.Errorf("%s: scope = %q", tier, got)
		}
	}
}

// A multi-site person re-consenting (the read→write upgrade) keeps the site
// they chose while it is still offered, and import keeps working.
func TestReconsentKeepsChosenSite(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	fake.Resources = `[{"id":"` + site1 + `","name":"A","url":"u","scopes":["read:jira-work"]},
		{"id":"` + site2 + `","name":"B","url":"u","scopes":["read:jira-work"]}]`
	fake.Jira = func(_ plugin.FetchRequest, w *httptest.ResponseRecorder) { _, _ = w.WriteString(`{"issues":[]}`) }
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	if err := s.ChooseSite(ctx, orgID, userID, site2); err != nil {
		t.Fatal(err)
	}
	fake.Scope = "read:jira-work write:issue:jira offline_access"
	if err := s.Connect(ctx, orgID, userID, "c", TierWrite); err != nil {
		t.Fatal(err)
	}
	if _, _, scopes, cloudID := grant(t, s, orgID, userID); cloudID == nil || *cloudID != site2 || !WriteCapable(scopes) {
		t.Fatalf("after upgrade: cloud %v scopes %v", cloudID, scopes)
	}
	if _, _, _, err := s.Search(ctx, orgID, userID, "project = X", "", ""); err != nil {
		t.Fatalf("import after upgrade: %v", err)
	}
	// The chosen site gone from the new grant: back to choosing.
	fake.Resources = `[{"id":"` + site1 + `","name":"A","url":"u","scopes":["read:jira-work"]},
		{"id":"44444444-4444-4444-8444-444444444444","name":"C","url":"u","scopes":["read:jira-work"]}]`
	if err := s.Connect(ctx, orgID, userID, "c", TierWrite); err != nil {
		t.Fatal(err)
	}
	if _, _, _, cloudID := grant(t, s, orgID, userID); cloudID != nil {
		t.Fatalf("kept a site no longer offered: %s", *cloudID)
	}
}

func allowTestWrite() bool { return true }

// WriteNumber's only request: PUT one issue with one field.
func TestWriteNumberWire(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	var got []plugin.FetchRequest
	fake.Jira = func(r plugin.FetchRequest, w *httptest.ResponseRecorder) {
		got = append(got, r)
		w.WriteHeader(http.StatusNoContent)
	}
	if err := s.WriteNumber(ctx, orgID, userID, site1, "AB-12", "customfield_10016", 5.5, allowTestWrite); err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].Method != http.MethodPut || !got[0].NoRedirect ||
		got[0].URL != "https://api.atlassian.com/ex/jira/"+site1+"/rest/api/3/issue/AB-12" ||
		string(got[0].Body) != `{"fields":{"customfield_10016":5.5}}` ||
		got[0].Headers["Authorization"] != "Bearer access-1" || got[0].Headers["Content-Type"] != "application/json" {
		t.Fatalf("requests = %+v", got)
	}
	// The signature carries no method or path: every string is data.
	ft := reflect.TypeOf(s.WriteNumber)
	want := []reflect.Type{reflect.TypeFor[context.Context](), reflect.TypeFor[string](), reflect.TypeFor[string](), reflect.TypeFor[string](), reflect.TypeFor[string](), reflect.TypeFor[string](), reflect.TypeFor[float64](), reflect.TypeFor[func() bool]()}
	if ft.NumIn() != len(want) {
		t.Fatalf("WriteNumber takes %d args", ft.NumIn())
	}
	for i, w := range want {
		if ft.In(i) != w {
			t.Fatalf("arg %d is %s", i, ft.In(i))
		}
	}
}

func TestWriteNumberRefusesBadInput(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	n := len(fake.Requests)
	for _, c := range []struct {
		cloud, key, field string
		v                 float64
	}{
		{site1, "ab-1", "customfield_1", 1},
		{site1, "AB_C-1", "customfield_1", 1},
		{site1, "AB-0", "customfield_1", 1},
		{site1, "AB-1/../x", "customfield_1", 1},
		{site1, "AB-1", "summary", 1},
		{site1, "AB-1", "customfield_1?x=1", 1},
		{site1, "AB-1", "customfield_1", math.NaN()},
		{site1, "AB-1", "customfield_1", math.Inf(1)},
		{site2, "AB-1", "customfield_1", 1},
		{"../x", "AB-1", "customfield_1", 1},
	} {
		if err := s.WriteNumber(ctx, orgID, userID, c.cloud, c.key, c.field, c.v, allowTestWrite); err == nil {
			t.Errorf("%+v accepted", c)
		}
		if math.IsNaN(c.v) || math.IsInf(c.v, 0) {
			continue // a read has no value
		}
		if _, err := s.ReadNumber(ctx, orgID, userID, c.cloud, c.key, c.field); err == nil {
			t.Errorf("read %+v accepted", c)
		}
	}
	if err := s.WriteNumber(ctx, orgID, userID, site2, "AB-1", "customfield_1", 1, allowTestWrite); !errors.Is(err, ErrUnknownSite) {
		t.Errorf("foreign site: %v", err)
	}
	for _, r := range fake.Requests[n:] {
		if r.Method != http.MethodPost { // only token calls may have happened
			t.Fatalf("sent %s %s", r.Method, r.URL)
		}
	}
}

// A 401 forces one refresh and one retry; a second 401 is an error but not
// needs_reconnect, which only invalid_grant sets.
func TestWriteNumberRefreshesOnce(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	var auths []string
	fake.Jira = func(r plugin.FetchRequest, w *httptest.ResponseRecorder) {
		auths = append(auths, r.Headers["Authorization"])
		if r.Headers["Authorization"] == "Bearer access-1" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
	if err := s.WriteNumber(ctx, orgID, userID, site1, "AB-1", "customfield_1", 3, allowTestWrite); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(auths, []string{"Bearer access-1", "Bearer access-2"}) {
		t.Fatalf("auths = %v", auths)
	}
	auths = nil
	fake.Jira = func(r plugin.FetchRequest, w *httptest.ResponseRecorder) {
		auths = append(auths, r.Headers["Authorization"])
		w.WriteHeader(http.StatusUnauthorized)
	}
	if err := s.WriteNumber(ctx, orgID, userID, site1, "AB-1", "customfield_1", 3, allowTestWrite); !errors.Is(err, ErrUnauthorized) {
		t.Fatalf("err = %v", err)
	}
	if len(auths) != 2 {
		t.Fatalf("calls = %d, want 2", len(auths))
	}
	if st, _ := s.Status(ctx, orgID, userID); st.NeedsReconnect {
		t.Fatal("a 401 set needs_reconnect")
	}
}

func TestWriteNumberStatuses(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	for status, want := range map[int]error{http.StatusForbidden: ErrAccessChanged, http.StatusBadRequest: ErrFieldRejected, http.StatusNotFound: ErrIssueNotFound, http.StatusInternalServerError: ErrUpstream} {
		fake.Jira = func(_ plugin.FetchRequest, w *httptest.ResponseRecorder) {
			w.WriteHeader(status)
			_, _ = w.WriteString(`{"errorMessages":["secret body"]}`)
		}
		err := s.WriteNumber(ctx, orgID, userID, site1, "AB-1", "customfield_1", 1, allowTestWrite)
		if !errors.Is(err, want) {
			t.Errorf("%d: %v", status, err)
		}
		if err != nil && strings.Contains(err.Error(), "secret body") {
			t.Errorf("%d: body leaked: %v", status, err)
		}
	}
	fake.Jira = func(_ plugin.FetchRequest, w *httptest.ResponseRecorder) {
		w.Header().Set("Retry-After", "17")
		w.WriteHeader(http.StatusTooManyRequests)
	}
	var rl *RateLimitedError
	if err := s.WriteNumber(ctx, orgID, userID, site1, "AB-1", "customfield_1", 1, allowTestWrite); !errors.As(err, &rl) || rl.Seconds != 17 {
		t.Fatalf("429: %v %+v", err, rl)
	}
}

func TestReadNumber(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	body := `{"key":"AB-1","fields":{"customfield_7":8}}`
	var got plugin.FetchRequest
	fake.Jira = func(r plugin.FetchRequest, w *httptest.ResponseRecorder) { got = r; _, _ = w.WriteString(body) }
	v, err := s.ReadNumber(ctx, orgID, userID, site1, "AB-1", "customfield_7")
	if err != nil || v == nil || *v != 8 {
		t.Fatalf("read = %v %v", v, err)
	}
	if got.Method != http.MethodGet || got.URL != "https://api.atlassian.com/ex/jira/"+site1+"/rest/api/3/issue/AB-1?fields=customfield_7" {
		t.Fatalf("request = %s %s", got.Method, got.URL)
	}
	body = `{"key":"AB-1","fields":{"customfield_7":null}}`
	if v, err := s.ReadNumber(ctx, orgID, userID, site1, "AB-1", "customfield_7"); err != nil || v != nil {
		t.Fatalf("null read = %v %v", v, err)
	}
	body = `{"key":"AB-1","fields":{}}`
	if v, err := s.ReadNumber(ctx, orgID, userID, site1, "AB-1", "customfield_7"); !errors.Is(err, ErrUpstream) || v != nil {
		t.Fatalf("missing field read = %v %v", v, err)
	}
}

func TestNumberFields(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	var got plugin.FetchRequest
	fake.Jira = func(r plugin.FetchRequest, w *httptest.ResponseRecorder) {
		got = r
		_, _ = w.WriteString(`[
			{"id":"customfield_10016","name":"Story point estimate","custom":true,"schema":{"type":"number"}},
			{"id":"customfield_10020","name":"Sprint","custom":true,"schema":{"type":"array"}},
			{"id":"timeestimate","name":"Remaining Estimate","custom":false,"schema":{"type":"number"}},
			{"id":"customfield_1","name":"Points","custom":true,"schema":{"type":"number"}}]`)
	}
	fields, err := s.NumberFields(ctx, orgID, userID, site1)
	want := []Field{{"customfield_10016", "Story point estimate"}, {"customfield_1", "Points"}}
	if err != nil || !slices.Equal(fields, want) {
		t.Fatalf("fields = %v %v", fields, err)
	}
	if got.Method != http.MethodGet || got.URL != "https://api.atlassian.com/ex/jira/"+site1+"/rest/api/3/field" {
		t.Fatalf("request = %s %s", got.Method, got.URL)
	}
	fake.Jira = func(_ plugin.FetchRequest, w *httptest.ResponseRecorder) { w.WriteHeader(http.StatusNotFound) }
	if _, err := s.NumberFields(ctx, orgID, userID, site1); !errors.Is(err, ErrAccessChanged) {
		t.Fatalf("404 on /field: %v", err)
	}
}

// A malformed cloud id is refused before the token is touched: with an
// expired access token, any token use would POST a refresh.
func TestMalformedCloudIDSendsNothing(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	expire(t, s, orgID, userID)
	n := len(fake.Requests)
	for _, bad := range []string{"../x", "a/b", ""} {
		if err := s.WriteNumber(ctx, orgID, userID, bad, "AB-1", "customfield_1", 1, allowTestWrite); !errors.Is(err, ErrBadWrite) {
			t.Errorf("write %q: %v", bad, err)
		}
		if _, err := s.ReadNumber(ctx, orgID, userID, bad, "AB-1", "customfield_1"); !errors.Is(err, ErrBadWrite) {
			t.Errorf("read %q: %v", bad, err)
		}
		if _, err := s.NumberFields(ctx, orgID, userID, bad); !errors.Is(err, ErrUnknownSite) {
			t.Errorf("fields %q: %v", bad, err)
		}
	}
	if got := len(fake.Requests) - n; got != 0 {
		t.Fatalf("%d requests sent", got)
	}
}
