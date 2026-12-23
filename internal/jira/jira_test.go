package jira

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/db"
	"github.com/lets-parley/parley/internal/dbtest"
	"github.com/lets-parley/parley/internal/plugin"
)

const site1 = "11111111-1111-4111-8111-111111111111"

// Fake is a recorded Atlassian: auth.atlassian.com's token endpoint and
// api.atlassian.com's accessible-resources. Refresh tokens rotate, and a
// spent one answers 403 invalid_grant as Atlassian does.
type Fake struct {
	mu        sync.Mutex
	Requests  []plugin.FetchRequest
	Forms     []url.Values
	live      map[string]bool
	n         int
	Resources string
	Delay     time.Duration
	// Scope is the token response's scope field. A nil value omits it.
	Scope any
	// Jira answers /ex/jira/ requests; nil is a 404.
	Jira func(r plugin.FetchRequest, w *httptest.ResponseRecorder)
}

func NewFake() *Fake {
	return &Fake{live: map[string]bool{}, Scope: "read:jira-work offline_access", Resources: `[
		{"id":"` + site1 + `","name":"Acme","url":"https://acme.atlassian.net","scopes":["read:jira-work"]},
		{"id":"22222222-2222-4222-8222-222222222222","name":"Wiki","url":"https://acme.atlassian.net/wiki","scopes":["read:confluence-content.all"]}]`}
}

func TestHasTokenScopeForm(t *testing.T) {
	const contentType = "application/x-www-form-urlencoded; charset=UTF-8"
	if !hasTokenScope([]byte("access_token=at&scope="), contentType) {
		t.Error("explicitly empty form scope was treated as omitted")
	}
	if hasTokenScope([]byte("access_token=at"), contentType) {
		t.Error("omitted form scope was treated as present")
	}
}

func (f *Fake) Fetch(_ context.Context, r plugin.FetchRequest) (*plugin.FetchResponse, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.Requests = append(f.Requests, r)
	if !r.NoRedirect {
		return nil, errors.New("redirects must not be followed")
	}
	u, _ := url.Parse(r.URL)
	rec := httptest.NewRecorder()
	switch u.Host + u.Path {
	case "auth.atlassian.com/oauth/token":
		form, _ := url.ParseQuery(string(r.Body))
		f.Forms = append(f.Forms, form)
		if form.Get("grant_type") == "refresh_token" {
			if !f.live[form.Get("refresh_token")] {
				rec.WriteHeader(http.StatusForbidden)
				_, _ = rec.WriteString(`{"error":"invalid_grant","error_description":"Unknown or invalid refresh token."}`)
				break
			}
			delete(f.live, form.Get("refresh_token"))
			time.Sleep(f.Delay)
		}
		f.n++
		refresh := fmt.Sprintf("refresh-%d", f.n)
		f.live[refresh] = true
		rec.Header().Set("Content-Type", "application/json")
		token := map[string]any{"access_token": fmt.Sprintf("access-%d", f.n), "refresh_token": refresh, "expires_in": 3600, "token_type": "Bearer"}
		if f.Scope != nil {
			token["scope"] = f.Scope
		}
		_ = json.NewEncoder(rec).Encode(token)
	case "api.atlassian.com/oauth/token/accessible-resources":
		_, _ = rec.WriteString(f.Resources)
	default:
		if f.Jira != nil && u.Host == "api.atlassian.com" && strings.HasPrefix(u.Path, "/ex/jira/") {
			f.Jira(r, rec)
			break
		}
		rec.WriteHeader(http.StatusNotFound)
	}
	h := map[string]string{}
	for k := range rec.Header() {
		h[strings.ToLower(k)] = rec.Header().Get(k) // as the fetch guard answers
	}
	return &plugin.FetchResponse{Status: rec.Code, Headers: h, Body: rec.Body.Bytes()}, nil
}

func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), dbtest.DSN(t))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(context.Background(), pool, slog.New(slog.NewTextHandler(os.Stderr, nil)), db.MigrationsFS); err != nil {
		t.Fatal(err)
	}
	return pool
}

func fixture(t *testing.T) (*Store, *Fake, string, string) {
	t.Helper()
	pool := testPool(t)
	ctx := context.Background()
	cipher, err := plugin.NewCipher("MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=")
	if err != nil {
		t.Fatal(err)
	}
	fake := NewFake()
	s := New(pool, &plugin.Store{Pool: pool, Cipher: cipher}, Config{ClientID: "cid", ClientSecret: "csecret", Fetch: fake.Fetch}, "https://parley.example/auth/jira/callback")
	var userID, orgID string
	if err := pool.QueryRow(ctx, "insert into users (name) values ('Ada') returning id::text").Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "select id::text from orgs where slug = 'default'").Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "insert into org_members (org_id, user_id, role) values ($1, $2, 'member')", orgID, userID); err != nil {
		t.Fatal(err)
	}
	return s, fake, orgID, userID
}

// The wire format Parley sends: the authorize URL Atlassian documents, and a
// form-encoded code exchange with the client credentials in the body only.
func TestExchangeWireFormat(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	u, _ := url.Parse(s.AuthCodeURL("st", TierRead))
	q := u.Query()
	if u.Host != "auth.atlassian.com" || u.Path != "/authorize" || q.Get("audience") != "api.atlassian.com" ||
		q.Get("prompt") != "consent" || q.Get("scope") != "read:jira-work offline_access" ||
		q.Get("response_type") != "code" || q.Get("state") != "st" || q.Get("client_id") != "cid" ||
		q.Get("redirect_uri") != "https://parley.example/auth/jira/callback" || q.Has("code_challenge") {
		t.Fatalf("authorize URL: %s", u)
	}
	if err := s.Connect(context.Background(), orgID, userID, "the-code", TierRead); err != nil {
		t.Fatal(err)
	}
	tokenReq := fake.Requests[0]
	if tokenReq.Method != http.MethodPost || tokenReq.URL != "https://auth.atlassian.com/oauth/token" ||
		tokenReq.Headers["Authorization"] != "" || tokenReq.Headers["Content-Type"] != "application/x-www-form-urlencoded" {
		t.Fatalf("token request: %+v", tokenReq)
	}
	want := url.Values{"grant_type": {"authorization_code"}, "code": {"the-code"}, "redirect_uri": {"https://parley.example/auth/jira/callback"}, "client_id": {"cid"}, "client_secret": {"csecret"}}
	if got := fake.Forms[0]; got.Encode() != want.Encode() {
		t.Fatalf("exchange form = %s, want %s", got.Encode(), want.Encode())
	}
	if r := fake.Requests[1]; r.Headers["Authorization"] != "Bearer access-1" || r.URL != resourcesURL {
		t.Fatalf("resources request: %+v", r)
	}
	st, err := s.Status(context.Background(), orgID, userID)
	if err != nil || !st.Connected || st.CloudID != site1 || len(st.Sites) != 1 || st.SiteName != "Acme" {
		t.Fatalf("status = %+v %v (confluence must be dropped, the one jira site chosen)", st, err)
	}
	raw, _ := json.Marshal(st)
	if bytes.Contains(raw, []byte("refresh-")) || bytes.Contains(raw, []byte("access-")) {
		t.Fatalf("status leaks a token: %s", raw)
	}
}

// The refresh wire format, rotation under the row lock, and two replicas
// (two stores, no shared memory) racing: one upstream refresh, both answered.
func TestRefreshRotatesOnceAcrossReplicas(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	// Expire the stored access token so the next use must refresh.
	expire(t, s, orgID, userID)
	other := New(s.Pool, s.Secrets, Config{ClientID: "cid", ClientSecret: "csecret", Fetch: fake.Fetch}, s.OAuth.RedirectURL)
	fake.Delay = 200 * time.Millisecond
	var wg sync.WaitGroup
	got := make([]string, 2)
	errs := make([]error, 2)
	for i, st := range []*Store{s, other} {
		wg.Add(1)
		go func() {
			defer wg.Done()
			got[i], _, errs[i] = st.AccessToken(ctx, orgID, userID)
		}()
	}
	wg.Wait()
	if errs[0] != nil || errs[1] != nil || got[0] != "access-2" || got[1] != "access-2" {
		t.Fatalf("got %v %v", got, errs)
	}
	refreshes := 0
	for _, f := range fake.Forms {
		if f.Get("grant_type") == "refresh_token" {
			refreshes++
			want := url.Values{"grant_type": {"refresh_token"}, "refresh_token": {"refresh-1"}, "client_id": {"cid"}, "client_secret": {"csecret"}}
			if f.Encode() != want.Encode() {
				t.Fatalf("refresh form = %s", f.Encode())
			}
		}
	}
	if refreshes != 1 {
		t.Fatalf("upstream refreshes = %d, want 1", refreshes)
	}
}

// expire rewrites the sealed access token's expiry into the past.
func expire(t *testing.T, s *Store, orgID, userID string) {
	t.Helper()
	ctx := context.Background()
	var id, key string
	var nonce, ct []byte
	if err := s.Pool.QueryRow(ctx, "select id::text, nonce, ciphertext, key_id from jira_user_connections where org_id=$1 and user_id=$2", orgID, userID).Scan(&id, &nonce, &ct, &key); err != nil {
		t.Fatal(err)
	}
	plain, err := s.Secrets.Cipher.OpenBound(key, plugin.JiraConnectionSecretAAD(id, scope(orgID, userID)), nonce, ct)
	if err != nil {
		t.Fatal(err)
	}
	var cur sealed
	_ = json.Unmarshal([]byte(plain), &cur)
	cur.Expiry = time.Now().Add(-time.Hour)
	raw, _ := json.Marshal(cur)
	nonce, ct, key, err = s.Secrets.Cipher.Seal(plugin.JiraConnectionSecretAAD(id, scope(orgID, userID)), string(raw))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(ctx, "update jira_user_connections set nonce=$2, ciphertext=$3, key_id=$4 where id=$1", id, nonce, ct, key); err != nil {
		t.Fatal(err)
	}
}

// A refused refresh marks the connection and is not retried.
func TestInvalidGrantNeedsReconnect(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	expire(t, s, orgID, userID)
	fake.live = map[string]bool{} // Atlassian forgot the token: idle expiry.
	if _, _, err := s.AccessToken(ctx, orgID, userID); !errors.Is(err, ErrNeedsReconnect) {
		t.Fatalf("err = %v", err)
	}
	n := len(fake.Requests)
	if _, _, err := s.AccessToken(ctx, orgID, userID); !errors.Is(err, ErrNeedsReconnect) || len(fake.Requests) != n {
		t.Fatalf("retried after invalid_grant: %v", err)
	}
	if st, _ := s.Status(ctx, orgID, userID); !st.NeedsReconnect {
		t.Fatal("status does not report needs_reconnect")
	}
}

// After a disconnect nothing is served, even with a token fetched moments ago.
func TestDisconnectStopsUse(t *testing.T) {
	s, _, orgID, userID := fixture(t)
	ctx := context.Background()
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AccessToken(ctx, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if err := s.Disconnect(ctx, orgID, userID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.AccessToken(ctx, orgID, userID); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("err = %v", err)
	}
}

func TestChooseSiteOnlyFromStoredSites(t *testing.T) {
	s, fake, orgID, userID := fixture(t)
	ctx := context.Background()
	fake.Resources = `[{"id":"` + site1 + `","name":"A","url":"u","scopes":["read:jira-work"]},
		{"id":"33333333-3333-4333-8333-333333333333","name":"B","url":"u","scopes":["write:jira-work"]},
		{"id":"not-a-uuid","name":"C","url":"u","scopes":["read:jira-work"]}]`
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); err != nil {
		t.Fatal(err)
	}
	if st, _ := s.Status(ctx, orgID, userID); st.CloudID != "" || len(st.Sites) != 2 {
		t.Fatalf("two sites must wait for a choice: %+v", st)
	}
	for _, bad := range []string{"22222222-2222-4222-8222-222222222222", "not-a-uuid", "../x"} {
		if err := s.ChooseSite(ctx, orgID, userID, bad); !errors.Is(err, ErrUnknownSite) {
			t.Errorf("%q: %v", bad, err)
		}
	}
	if err := s.ChooseSite(ctx, orgID, userID, "33333333-3333-4333-8333-333333333333"); err != nil {
		t.Fatal(err)
	}
}

// A revoked member never gets a row.
func TestConnectRefusesRevokedMembers(t *testing.T) {
	s, _, orgID, userID := fixture(t)
	ctx := context.Background()
	if _, err := s.Pool.Exec(ctx, "update org_members set revoked_at = now() where user_id = $1", userID); err != nil {
		t.Fatal(err)
	}
	if err := s.Connect(ctx, orgID, userID, "c", TierRead); !errors.Is(err, ErrNotConnected) {
		t.Fatalf("revoked member connected: %v", err)
	}
}

// A revoke in flight when Connect runs: Connect waits for it and stores
// nothing, so a later restore has nothing to revive.
func TestConnectRacingARevokeStoresNothing(t *testing.T) {
	s, _, orgID, userID := fixture(t)
	ctx := context.Background()
	revoke, err := s.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := revoke.Exec(ctx, "update org_members set revoked_at = now() where org_id = $1 and user_id = $2", orgID, userID); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- s.Connect(ctx, orgID, userID, "c", TierRead) }()
	time.Sleep(300 * time.Millisecond)
	if _, err := revoke.Exec(ctx, "delete from jira_user_connections where org_id = $1 and user_id = $2", orgID, userID); err != nil {
		t.Fatal(err)
	}
	if err := revoke.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrNotConnected) {
		t.Fatalf("connect during a revoke: %v", err)
	}
	var n int
	if err := s.Pool.QueryRow(ctx, "select count(*) from jira_user_connections where user_id = $1", userID).Scan(&n); err != nil || n != 0 {
		t.Fatalf("a row survived the revoke: %d %v", n, err)
	}
}
