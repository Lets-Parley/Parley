// Package jira holds one person's Jira Cloud connection in one org: the
// Atlassian OAuth 2.0 (3LO) exchange, the sealed refresh token, and the
// refresh that rotates it, and the read-only issue search that spends it.
package jira

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"golang.org/x/oauth2"

	"github.com/lets-parley/parley/internal/plugin"
)

// Hosts is the whole egress allowlist for this package.
var Hosts = []string{"auth.atlassian.com", "api.atlassian.com"}

const resourcesURL = "https://api.atlassian.com/oauth/token/accessible-resources"

var (
	// ErrNotConnected means the caller has no usable connection in this org.
	ErrNotConnected = errors.New("jira is not connected")
	// ErrNeedsReconnect means Atlassian refused the refresh token; the person
	// has to connect again.
	ErrNeedsReconnect = errors.New("jira connection needs to be reconnected")
	// ErrUnknownSite means a cloud id that is not one of the stored sites.
	ErrUnknownSite = errors.New("not one of this connection's Jira sites")
	// ErrNoSite means the connection reaches several sites and none is chosen.
	ErrNoSite = errors.New("no jira site chosen")
	// ErrBadQuery means Jira refused the query itself (a 400).
	ErrBadQuery = errors.New("jira refused the query")
	// ErrAccessChanged is a 403 or 404 from the site: the caller's access to
	// it, or to the issue, is not what it was.
	ErrAccessChanged = errors.New("jira access changed")
	// ErrUpstream is every Atlassian failure. The response body is never
	// carried: an oauth2.RetrieveError embeds it in its Error().
	ErrUpstream = errors.New("atlassian refused the request")
)

// Fetch sends one request through the plugin fetch guard.
type Fetch func(ctx context.Context, req plugin.FetchRequest) (*plugin.FetchResponse, error)

// Config is what the operator registers with Atlassian.
type Config struct {
	ClientID, ClientSecret string
	// RedirectURL is {BASE_URL}/auth/jira/callback, registered with Atlassian.
	RedirectURL string
	// Fetch overrides the egress path; nil is the plugin fetch guard. Tests
	// point it at a fake Atlassian.
	Fetch Fetch
}

// Site is one Jira site the connection can reach.
type Site struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	URL  string `json:"url"`
}

// Status is everything the client may see about a connection: never a token.
type Status struct {
	Connected          bool   `json:"connected"`
	CloudID            string `json:"cloudId,omitempty"`
	SiteName           string `json:"siteName,omitempty"`
	Sites              []Site `json:"sites"`
	NeedsReconnect     bool   `json:"needsReconnect"`
	ConnectionRevision string `json:"connectionRevision,omitempty"`
	// CanWrite reports whether the stored grant allows writes from Parley.
	CanWrite bool `json:"canWrite"`
	// GrantGeneration changes on reconnect, and stays stable through refresh.
	GrantGeneration string `json:"-"`
}

// Store keeps connections in jira_user_connections.
type Store struct {
	Pool    *pgxpool.Pool
	Secrets *plugin.Store
	OAuth   *oauth2.Config
	fetch   Fetch
}

// sealed is the plaintext of a row's ciphertext. The access token rides with
// the refresh token, so a replica that waited on the row lock finds the one
// the first replica just fetched instead of refreshing again, and every use
// reads the row, so nothing outlives a disconnect.
type sealed struct {
	Refresh string    `json:"r"`
	Access  string    `json:"a"`
	Expiry  time.Time `json:"e"`
}

func (s *Store) seal(ctx context.Context, tx pgx.Tx, id, orgID, userID string, t *oauth2.Token) ([]byte, []byte, string, error) {
	raw, _ := json.Marshal(sealed{t.RefreshToken, t.AccessToken, t.Expiry})
	return s.Secrets.SealBoundInTx(ctx, tx, plugin.JiraConnectionSecretAAD(id, scope(orgID, userID)), string(raw))
}

// New builds a store whose callback is redirectURL.
func New(pool *pgxpool.Pool, secrets *plugin.Store, cfg Config, redirectURL string) *Store {
	if cfg.RedirectURL != "" {
		redirectURL = cfg.RedirectURL
	}
	f := cfg.Fetch
	if f == nil {
		fetcher := &plugin.Fetcher{}
		f = func(ctx context.Context, r plugin.FetchRequest) (*plugin.FetchResponse, error) {
			return fetcher.Do(ctx, Hosts, r, false)
		}
	}
	return &Store{Pool: pool, Secrets: secrets, fetch: f, OAuth: &oauth2.Config{
		ClientID: cfg.ClientID, ClientSecret: cfg.ClientSecret, RedirectURL: redirectURL,
		Scopes: []string{"read:jira-work", "offline_access"},
		Endpoint: oauth2.Endpoint{
			AuthURL:  "https://auth.atlassian.com/authorize",
			TokenURL: "https://auth.atlassian.com/oauth/token",
			// Explicit: auto-detect retries a failed call in the other style,
			// sending the secret twice and spending a rotating refresh token.
			AuthStyle: oauth2.AuthStyleInParams,
		},
	}}
}

// Paused reports that no secret key is configured, so nothing can be stored.
func (s *Store) Paused() bool { return s.Secrets == nil || s.Secrets.Cipher == nil }

// Consent tiers. The write tier adds only granular write:issue:jira; anything
// else asks for the read tier.
const (
	TierRead  = "read"
	TierWrite = "write"
)

// AuthCodeURL is where the browser goes to consent at the given tier.
func (s *Store) AuthCodeURL(state, tier string) string {
	scopes := strings.Join(s.OAuth.Scopes, " ")
	if tier == TierWrite {
		scopes = "read:jira-work write:issue:jira offline_access"
	}
	return s.OAuth.AuthCodeURL(state,
		oauth2.SetAuthURLParam("scope", scopes),
		oauth2.SetAuthURLParam("audience", "api.atlassian.com"),
		oauth2.SetAuthURLParam("prompt", "consent"))
}

// transport adapts the fetch guard to an http.RoundTripper for x/oauth2.
type transport struct {
	fetch        Fetch
	scopePresent *bool
}

func (t transport) RoundTrip(req *http.Request) (*http.Response, error) {
	var body []byte
	if req.Body != nil {
		b, err := io.ReadAll(req.Body)
		_ = req.Body.Close()
		if err != nil {
			return nil, err
		}
		body = b
	}
	headers := map[string]string{}
	for k := range req.Header {
		headers[k] = req.Header.Get(k)
	}
	r, err := t.fetch(req.Context(), plugin.FetchRequest{Method: req.Method, URL: req.URL.String(), Headers: headers, Body: body, NoRedirect: true})
	if err != nil {
		return nil, err
	}
	h := http.Header{}
	for k, v := range r.Headers {
		h.Set(k, v)
	}
	if t.scopePresent != nil {
		*t.scopePresent = hasTokenScope(r.Body, h.Get("Content-Type"))
	}
	return &http.Response{StatusCode: r.Status, Status: http.StatusText(r.Status), Header: h, Body: io.NopCloser(bytes.NewReader(r.Body)), ContentLength: int64(len(r.Body)), Request: req}, nil
}

// Extra conflates a missing scope with a null JSON value and with an empty form value.
func hasTokenScope(body []byte, contentType string) bool {
	mediaType, _, _ := mime.ParseMediaType(contentType)
	switch mediaType {
	case "application/x-www-form-urlencoded", "text/plain":
		form, _ := url.ParseQuery(string(body))
		return form.Has("scope")
	default:
		var fields struct {
			Scope json.RawMessage `json:"scope"`
		}
		return json.Unmarshal(body, &fields) != nil || fields.Scope != nil
	}
}

func (s *Store) ctx(ctx context.Context, scopePresent *bool) context.Context {
	return context.WithValue(ctx, oauth2.HTTPClient, &http.Client{Transport: transport{fetch: s.fetch, scopePresent: scopePresent}})
}

// Reason is the only thing about an upstream failure that may be logged.
func Reason(err error) string {
	var re *oauth2.RetrieveError
	if errors.As(err, &re) && re.Response != nil {
		return fmt.Sprintf("token endpoint answered %d", re.Response.StatusCode)
	}
	return "atlassian request failed"
}

var uuidRE = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// ValidCloudID guards every cloud id before it goes into /ex/jira/{cloudid}.
func ValidCloudID(id string) bool { return uuidRE.MatchString(id) }

// jiraSites keeps the accessible resources that carry a Jira scope with a
// valid cloud id; Confluence and other containers are dropped.
func jiraSites(raw []byte) ([]Site, error) {
	var all []struct {
		Site
		Scopes []string `json:"scopes"`
	}
	if err := json.Unmarshal(raw, &all); err != nil {
		return nil, err
	}
	sites := []Site{}
	for _, r := range all {
		for _, sc := range r.Scopes {
			if strings.Contains(sc, ":jira-") && ValidCloudID(r.ID) {
				sites = append(sites, r.Site)
				break
			}
		}
	}
	return sites, nil
}

func scope(orgID, userID string) string { return orgID + "|" + userID }

// parseScopes splits a token response's space-separated scope string.
func parseScopes(raw string) []string { return strings.Fields(raw) }

func tokenScopes(t *oauth2.Token) []string {
	raw, _ := t.Extra("scope").(string)
	return parseScopes(raw)
}

func withoutIssueWriteScope(scopes []string) []string {
	return slices.DeleteFunc(scopes, func(scope string) bool { return scope == "write:issue:jira" })
}

// WriteCapable reports the grant Parley asks for to set an issue field:
// read:jira-work and granular write:issue:jira, without classic
// write:jira-work or any delete: scope. Atlassian also enforces its own grant.
func WriteCapable(scopes []string) bool {
	read, write := false, false
	for _, sc := range scopes {
		switch {
		case sc == "write:jira-work", strings.HasPrefix(sc, "delete:"):
			return false
		case sc == "read:jira-work":
			read = true
		case sc == "write:issue:jira":
			write = true
		}
	}
	return read && write
}

// Connect trades the authorization code for tokens, lists the Jira sites,
// and stores the sealed refresh token. Exactly one site is chosen for the
// person; otherwise cloud_id waits for ChooseSite.
func (s *Store) Connect(ctx context.Context, orgID, userID, code, tier string) error {
	if s.Paused() {
		return plugin.ErrNoSecretKey
	}
	tok, err := s.OAuth.Exchange(s.ctx(ctx, nil), code)
	if err != nil {
		return fmt.Errorf("%w: %s", ErrUpstream, Reason(err))
	}
	if tok.RefreshToken == "" {
		return fmt.Errorf("%w: no refresh token", ErrUpstream)
	}
	r, err := s.fetch(ctx, plugin.FetchRequest{Method: http.MethodGet, URL: resourcesURL, NoRedirect: true,
		Headers: map[string]string{"Authorization": "Bearer " + tok.AccessToken, "Accept": "application/json"}})
	if err != nil || r.Status != http.StatusOK {
		return fmt.Errorf("%w: accessible resources", ErrUpstream)
	}
	sites, err := jiraSites(r.Body)
	if err != nil {
		return fmt.Errorf("%w: accessible resources", ErrUpstream)
	}
	var cloudID *string
	if len(sites) == 1 {
		cloudID = &sites[0].ID
	}
	rawSites, _ := json.Marshal(sites)

	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id string
	if err := tx.QueryRow(ctx, "select gen_random_uuid()::text").Scan(&id); err != nil {
		return err
	}
	nonce, ct, key, err := s.seal(ctx, tx, id, orgID, userID, tok)
	if err != nil {
		return err
	}
	// Locking the membership row makes a concurrent revoke wait for this
	// insert (and then delete it), or this insert wait for the revoke and
	// find the membership gone.
	var member bool
	if err := tx.QueryRow(ctx, `select exists (select 1 from org_members m join users u on u.id = m.user_id
		where m.org_id = $1 and m.user_id = $2 and m.revoked_at is null and u.link_id is null for share of m)`,
		orgID, userID).Scan(&member); err != nil {
		return err
	}
	if !member {
		return ErrNotConnected
	}
	scopes := tokenScopes(tok)
	if tier != TierWrite {
		scopes = withoutIssueWriteScope(scopes)
	}
	// The id moves with the ciphertext on a reconnect: the seal is bound to
	// it, and a concurrent connect waits on the unique index and overwrites
	// both together. A re-consent keeps the chosen site while the new grant
	// still offers it, and is a new grant: grant_generation moves.
	tag, err := tx.Exec(ctx, `
		insert into jira_user_connections (id, org_id, user_id, cloud_id, sites, nonce, ciphertext, key_id, scopes)
		select $1, $2, $3, $4, $5, $6, $7, $8, $9
		where exists (select 1 from users where id = $3 and link_id is null)
		  and exists (select 1 from org_members where org_id = $2 and user_id = $3 and revoked_at is null)
		on conflict (org_id, user_id) do update set id = excluded.id,
			cloud_id = coalesce(excluded.cloud_id, case when exists (select 1 from jsonb_array_elements(excluded.sites) e
				where e->>'id' = jira_user_connections.cloud_id) then jira_user_connections.cloud_id end),
			sites = excluded.sites, nonce = excluded.nonce, ciphertext = excluded.ciphertext,
			key_id = excluded.key_id, scopes = excluded.scopes, generation = gen_random_uuid(),
			grant_generation = gen_random_uuid(), needs_reconnect = false, updated_at = now()`,
		id, orgID, userID, cloudID, rawSites, nonce, ct, key, scopes)
	if err != nil {
		return fmt.Errorf("storing the jira connection: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotConnected
	}
	return tx.Commit(ctx)
}

// live is the join every read takes: an ordinary user, still in the org.
const live = `from jira_user_connections c
	join users u on u.id = c.user_id and u.link_id is null
	join org_members m on m.org_id = c.org_id and m.user_id = c.user_id and m.revoked_at is null
	where c.org_id = $1 and c.user_id = $2`

// Status reads the connection without opening the token.
func (s *Store) Status(ctx context.Context, orgID, userID string) (Status, error) {
	st := Status{Sites: []Site{}}
	var cloudID *string
	var raw []byte
	var scopes []string
	err := s.Pool.QueryRow(ctx, "select c.cloud_id, c.sites, c.needs_reconnect, c.scopes, c.grant_generation::text "+live, orgID, userID).
		Scan(&cloudID, &raw, &st.NeedsReconnect, &scopes, &st.GrantGeneration)
	if errors.Is(err, pgx.ErrNoRows) {
		return st, nil
	}
	if err != nil {
		return st, err
	}
	st.Connected = true
	st.CanWrite = WriteCapable(scopes)
	revision := sha256.Sum256([]byte(st.GrantGeneration))
	st.ConnectionRevision = hex.EncodeToString(revision[:])
	if cloudID != nil {
		st.CloudID = *cloudID
	}
	_ = json.Unmarshal(raw, &st.Sites)
	for _, site := range st.Sites {
		if site.ID == st.CloudID {
			st.SiteName = site.Name
		}
	}
	return st, nil
}

// ChooseSite sets cloud_id to one of the stored sites.
func (s *Store) ChooseSite(ctx context.Context, orgID, userID, cloudID string) error {
	if !ValidCloudID(cloudID) {
		return ErrUnknownSite
	}
	tag, err := s.Pool.Exec(ctx, `update jira_user_connections c set cloud_id = $3, updated_at = now()
		from users u, org_members m
		where u.id = c.user_id and u.link_id is null
		  and m.org_id = c.org_id and m.user_id = c.user_id and m.revoked_at is null
		  and c.org_id = $1 and c.user_id = $2
		  and exists (select 1 from jsonb_array_elements(c.sites) e where e->>'id' = $3)`, orgID, userID, cloudID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrUnknownSite
	}
	return nil
}

// Disconnect deletes the row. Atlassian keeps the grant until the person
// revokes it there; the local token is gone on the next request.
func (s *Store) Disconnect(ctx context.Context, orgID, userID string) error {
	_, err := s.Pool.Exec(ctx, "delete from jira_user_connections where org_id = $1 and user_id = $2", orgID, userID)
	return err
}

// AccessToken returns a live access token and the chosen cloud id. The
// refresh runs under the row lock and the rotated refresh token is resealed
// in the same transaction, so replicas racing here make one upstream call.
// The lock is held across that one call, bounded by the fetch timeout. If
// the commit fails after Atlassian rotated the token, its reuse window is
// the only recovery.
func (s *Store) AccessToken(ctx context.Context, orgID, userID string) (string, string, error) {
	return s.accessToken(ctx, orgID, userID, false)
}

// accessToken with force refreshes even a token that has not expired: Jira
// answered 401 to it.
func (s *Store) accessToken(ctx context.Context, orgID, userID string, force bool) (string, string, error) {
	if s.Paused() {
		return "", "", plugin.ErrNoSecretKey
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id, key string
	var cloudID *string
	var nonce, ct []byte
	var needs bool
	var priorScopes []string
	err = tx.QueryRow(ctx, "select c.id::text, c.cloud_id, c.nonce, c.ciphertext, c.key_id, c.needs_reconnect, c.scopes "+live+" for update of c",
		orgID, userID).Scan(&id, &cloudID, &nonce, &ct, &key, &needs, &priorScopes)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", ErrNotConnected
	}
	if err != nil {
		return "", "", err
	}
	if cloudID == nil {
		return "", "", ErrNoSite
	}
	if needs {
		return "", "", ErrNeedsReconnect
	}
	plain, err := s.Secrets.Cipher.OpenBound(key, plugin.JiraConnectionSecretAAD(id, scope(orgID, userID)), nonce, ct)
	var cur sealed
	if err != nil || json.Unmarshal([]byte(plain), &cur) != nil || cur.Refresh == "" {
		// A row no key opens reads as not connected; reconnecting replaces it.
		return "", "", ErrNotConnected
	}
	if !force && cur.Access != "" && time.Until(cur.Expiry) > time.Minute {
		return cur.Access, *cloudID, nil
	}
	// From here a rotated refresh token must reach the commit even if the
	// caller goes away; the fetch timeout still bounds the upstream call.
	ctx = context.WithoutCancel(ctx)
	var scopePresent bool
	tok, err := s.OAuth.TokenSource(s.ctx(ctx, &scopePresent), &oauth2.Token{RefreshToken: cur.Refresh}).Token()
	if err != nil {
		var re *oauth2.RetrieveError
		if errors.As(err, &re) && re.ErrorCode == "invalid_grant" {
			if _, err := tx.Exec(ctx, "update jira_user_connections set needs_reconnect = true, updated_at = now() where id = $1", id); err != nil {
				return "", "", err
			}
			if err := tx.Commit(ctx); err != nil {
				return "", "", err
			}
			return "", "", ErrNeedsReconnect
		}
		return "", "", fmt.Errorf("%w: %s", ErrUpstream, Reason(err))
	}
	nonce, ct, key, err = s.seal(ctx, tx, id, orgID, userID, tok)
	if err != nil {
		return "", "", err
	}
	// Refresh keeps the grant generation and can only retain or reduce write authority.
	scopes := tokenScopes(tok)
	if !scopePresent {
		scopes = priorScopes
	} else if !WriteCapable(priorScopes) {
		scopes = withoutIssueWriteScope(scopes)
	}
	if _, err := tx.Exec(ctx, `update jira_user_connections set nonce = $2, ciphertext = $3, key_id = $4,
		scopes = $5, generation = gen_random_uuid(), updated_at = now() where id = $1`, id, nonce, ct, key, scopes); err != nil {
		return "", "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return "", "", err
	}
	return tok.AccessToken, *cloudID, nil
}
