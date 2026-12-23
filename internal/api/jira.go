package api

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/poker"
	"github.com/lets-parley/parley/internal/store"
)

const (
	jiraFlowCookie = "parley_jira_connect"
	jiraFlowTTL    = 10 * time.Minute
)

type jiraFlow struct {
	State   string `json:"s"`
	Expires int64  `json:"e"`
	// Tier is the consent tier asked for; the cookie is sealed, so it is
	// the one the server chose: read, or write when the person asked for it.
	Tier string `json:"t"`
}

// jiraStateAAD binds the flow cookie to the user who started it and the org
// it is for, so another user's cookie, or one with its org edited, never opens.
func jiraStateAAD(userID, orgID string) []byte {
	return []byte("jira-connect-state|" + userID + "|" + orgID)
}

// requireJira answers 404 while the Jira connection is off, and 503 while it
// is configured but has no key to seal with. The routes are registered either
// way so the SPA fallback never answers them.
func (a *app) requireJira(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.jira == nil {
			http.NotFound(w, r)
			return
		}
		if a.jira.Paused() {
			http.Error(w, `{"error":"jira is unavailable: PLUGIN_SECRET_KEY is not set"}`, http.StatusServiceUnavailable)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *app) setJiraFlowCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name: jiraFlowCookie, Value: value, Path: "/auth/jira", HttpOnly: true,
		// Lax: the browser returns from auth.atlassian.com on a top-level GET.
		SameSite: http.SameSiteLaxMode, Secure: a.secureCookies, MaxAge: maxAge,
	})
}

func (a *app) handleJiraConnect(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	org := orgFrom(r.Context())
	// Read unless the person asks to let Parley write estimates; any other
	// value is refused rather than read as one of the two.
	tier := r.URL.Query().Get("tier")
	switch tier {
	case "":
		tier = jira.TierRead
	case jira.TierRead, jira.TierWrite:
	default:
		http.Error(w, `{"error":"unknown jira tier"}`, http.StatusBadRequest)
		return
	}
	flow := jiraFlow{State: randomToken(), Expires: a.now().Add(jiraFlowTTL).Unix(), Tier: tier}
	blob, _ := json.Marshal(flow)
	nonce, sealed, key, err := a.jira.Secrets.Cipher.Seal(jiraStateAAD(p.UserID, org.ID), string(blob))
	if err != nil {
		http.Error(w, `{"error":"could not start the jira connection"}`, http.StatusInternalServerError)
		return
	}
	enc := base64.RawURLEncoding.EncodeToString
	a.setJiraFlowCookie(w, org.ID+"."+enc(nonce)+"."+enc(sealed)+"."+key, int(jiraFlowTTL.Seconds()))
	writeJSON(w, http.StatusOK, map[string]string{"url": a.jira.AuthCodeURL(flow.State, flow.Tier)})
}

// readJiraFlow opens the flow cookie for the signed-in user, returning the
// org and consent tier. Anything forged, foreign or expired is refused.
func (a *app) readJiraFlow(r *http.Request, userID string) (orgID, tier string, ok bool) {
	c, err := r.Cookie(jiraFlowCookie)
	if err != nil {
		return "", "", false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 4 {
		return "", "", false
	}
	nonce, err1 := base64.RawURLEncoding.DecodeString(parts[1])
	sealed, err2 := base64.RawURLEncoding.DecodeString(parts[2])
	if err1 != nil || err2 != nil {
		return "", "", false
	}
	plain, err := a.jira.Secrets.Cipher.OpenBound(parts[3], jiraStateAAD(userID, parts[0]), nonce, sealed)
	var flow jiraFlow
	if err != nil || json.Unmarshal([]byte(plain), &flow) != nil || a.now().Unix() > flow.Expires {
		return "", "", false
	}
	if subtle.ConstantTimeCompare([]byte(flow.State), []byte(r.URL.Query().Get("state"))) != 1 {
		return "", "", false
	}
	return parts[0], flow.Tier, true
}

func (a *app) handleJiraCallback(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	// Cleared before anything else, so no answer below leaves it replayable.
	a.setJiraFlowCookie(w, "", -1)
	p, ok := PrincipalFrom(r.Context())
	if !ok || p.IsLinkGuest() || p.Embedded {
		http.Error(w, "Sign in to Parley, then connect Jira again from your profile.", http.StatusUnauthorized)
		return
	}
	orgID, tier, ok := a.readJiraFlow(r, p.UserID)
	if !ok {
		http.Error(w, "That Jira connection did not match the one you started. Start again from your profile.", http.StatusBadRequest)
		return
	}
	if r.URL.Query().Get("error") != "" {
		http.Redirect(w, r, "/profile", http.StatusFound)
		return
	}
	if member, err := a.orgs.IsMember(r.Context(), orgID, p.UserID); err != nil || !member {
		http.Error(w, "You are no longer a member of that organization.", http.StatusForbidden)
		return
	}
	// The code and Atlassian's bodies are never logged; Connect's errors
	// carry only a status.
	if err := a.jira.Connect(r.Context(), orgID, p.UserID, r.URL.Query().Get("code"), tier); err != nil {
		slog.Warn("jira connect failed", "user_id", p.UserID, "org_id", orgID, "reason", err.Error())
		http.Error(w, "Jira did not connect. Try again from your profile.", http.StatusBadGateway)
		return
	}
	http.Redirect(w, r, "/profile", http.StatusFound)
}

func (a *app) handleJiraStatus(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	st, err := a.jira.Status(r.Context(), orgFrom(r.Context()).ID, p.UserID)
	if err != nil {
		http.Error(w, `{"error":"could not read the jira connection"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (a *app) handleJiraDisconnect(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	if err := a.jira.Disconnect(r.Context(), orgFrom(r.Context()).ID, p.UserID); err != nil {
		http.Error(w, `{"error":"could not disconnect jira"}`, http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) handleJiraSite(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	var body struct {
		CloudID string `json:"cloudId"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	err := a.jira.ChooseSite(r.Context(), orgFrom(r.Context()).ID, p.UserID, body.CloudID)
	if errors.Is(err, jira.ErrUnknownSite) {
		http.Error(w, `{"error":"not one of your jira sites"}`, http.StatusBadRequest)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not choose the jira site"}`, http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// jiraRoomOrg is the org a poker room belongs to, when the caller is still a
// member of it. Anything else reads as a room with no Jira to offer.
func (a *app) jiraRoomOrg(w http.ResponseWriter, r *http.Request) (string, bool) {
	sess := sessionFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	var orgID string
	if sess.Kind != "poker" || a.pool.QueryRow(r.Context(), `select sp.org_id::text from spaces sp
		join org_members om on om.org_id = sp.org_id and om.user_id = $2 and om.revoked_at is null
		where sp.id = $1`, sess.SpaceID, p.UserID).Scan(&orgID) != nil {
		http.NotFound(w, r)
		return "", false
	}
	return orgID, true
}

// writeJiraError answers an upstream failure by its kind alone; Jira's bodies
// are never shown or logged.
func writeJiraError(w http.ResponseWriter, err error) {
	var rl *jira.RateLimitedError
	switch {
	case errors.Is(err, jira.ErrNotConnected):
		http.Error(w, `{"error":"jira is not connected"}`, http.StatusNotFound)
	case errors.Is(err, jira.ErrNoSite):
		http.Error(w, `{"error":"choose a Jira site"}`, http.StatusConflict)
	case errors.Is(err, jira.ErrNeedsReconnect):
		http.Error(w, `{"error":"reconnect Jira","reconnect":true}`, http.StatusUnauthorized)
	case errors.As(err, &rl):
		if rl.RetryAfter != "" {
			w.Header().Set("Retry-After", rl.RetryAfter)
		}
		http.Error(w, `{"error":"Jira is busy, try again shortly"}`, http.StatusTooManyRequests)
	case errors.Is(err, jira.ErrAccessChanged):
		http.Error(w, `{"error":"Your Jira access to that site changed — reconnect","reconnect":true,"accessChanged":true}`, http.StatusConflict)
	case errors.Is(err, jira.ErrSiteChanged):
		writeJSON(w, http.StatusConflict, map[string]any{"error": "Your Jira site changed. Search again.", "siteChanged": true})
	case errors.Is(err, jira.ErrTimeout):
		http.Error(w, `{"error":"Jira took too long to answer. Nothing was imported; try fewer issues."}`, http.StatusGatewayTimeout)
	case errors.Is(err, jira.ErrBadQuery):
		http.Error(w, `{"error":"Jira refused that search"}`, http.StatusBadRequest)
	default:
		slog.Warn("jira search failed", "reason", err.Error())
		http.Error(w, `{"error":"Jira did not answer"}`, http.StatusBadGateway)
	}
}

func (a *app) handleJiraSearch(w http.ResponseWriter, r *http.Request) {
	orgID, ok := a.jiraRoomOrg(w, r)
	if !ok {
		return
	}
	var body struct {
		JQL           string   `json:"jql"`
		Keys          []string `json:"keys"`
		NextPageToken string   `json:"nextPageToken"`
		SiteBinding   string   `json:"siteBinding"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	p, _ := PrincipalFrom(r.Context())
	var issues []jira.Issue
	var next, binding string
	var err error
	switch {
	case len(body.Keys) > 0:
		keys, ok := jiraKeys(w, body.Keys)
		if !ok {
			return
		}
		issues, binding, err = a.jira.Fetch(r.Context(), orgID, p.UserID, keys, "")
	case body.JQL != "" && len(body.JQL) <= 1024:
		if body.NextPageToken != "" && body.SiteBinding == "" {
			writeError(w, http.StatusBadRequest, "search again before loading more issues")
			return
		}
		issues, next, binding, err = a.jira.Search(r.Context(), orgID, p.UserID, body.JQL, body.NextPageToken, body.SiteBinding)
	default:
		http.Error(w, `{"error":"give a JQL query of at most 1 KB, or issue keys"}`, http.StatusBadRequest)
		return
	}
	if err != nil {
		writeJiraError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"issues": issues, "nextPageToken": next, "siteBinding": binding, "missing": missingKeys(body.Keys, issues)})
}

// missingKeys is what was asked for and not returned: absent, or hidden from
// the caller. Always a list, never null.
func missingKeys(asked []string, got []jira.Issue) []string {
	have := map[string]bool{}
	for _, i := range got {
		have[i.Key] = true
		for _, alias := range i.Aliases {
			have[alias] = true
		}
	}
	missing := []string{}
	for _, k := range asked {
		if !have[k] && !slices.Contains(missing, k) {
			missing = append(missing, k)
		}
	}
	return missing
}

// jiraKeys validates and de-duplicates the chosen keys.
func jiraKeys(w http.ResponseWriter, raw []string) ([]string, bool) {
	seen := map[string]bool{}
	var keys []string
	for _, k := range raw {
		if !jira.KeyRE.MatchString(k) {
			http.Error(w, `{"error":"not a Jira issue key"}`, http.StatusBadRequest)
			return nil, false
		}
		if !seen[k] {
			seen[k] = true
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 || len(keys) > jira.PageSize {
		http.Error(w, `{"error":"choose between 1 and 50 issues"}`, http.StatusBadRequest)
		return nil, false
	}
	return keys, true
}

// jiraTitle strips control and format characters (bidi overrides,
// zero-widths) and line/paragraph separators, and cuts a summary to the title
// limit. A summary with nothing left is titled by its key.
func jiraTitle(summary, key string) string {
	t := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.Is(unicode.Cf, r) || r == '\u2028' || r == '\u2029' {
			return -1
		}
		return r
	}, summary))
	if utf8.RuneCountInString(t) > 200 {
		t = strings.TrimSpace(string([]rune(t)[:200]))
	}
	if t == "" {
		return key
	}
	return t
}

// handleJiraImport copies the selected issues after re-reading their titles
// on the site that the facilitator searched.
func (a *app) handleJiraImport(w http.ResponseWriter, r *http.Request) {
	orgID, ok := a.jiraRoomOrg(w, r)
	if !ok {
		return
	}
	var body struct {
		Keys        []string `json:"keys"`
		SiteBinding string   `json:"siteBinding"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	keys, ok := jiraKeys(w, body.Keys)
	if !ok {
		return
	}
	if body.SiteBinding == "" {
		writeError(w, http.StatusBadRequest, "search jira again before importing")
		return
	}
	p, _ := PrincipalFrom(r.Context())
	issues, _, err := a.jira.Fetch(r.Context(), orgID, p.UserID, keys, body.SiteBinding)
	if err != nil {
		writeJiraError(w, err)
		return
	}
	stories := make([]poker.NewStory, 0, len(issues))
	for _, i := range issues {
		st := poker.NewStory{Title: jiraTitle(i.Summary, i.Key), Ref: i.Key, JiraCloudID: i.CloudID, JiraKey: i.Key}
		if msg := poker.ValidStory(st.Title, st.Ref); msg != "" {
			http.Error(w, `{"error":"`+msg+`"}`, http.StatusBadRequest)
			return
		}
		stories = append(stories, st)
	}
	sess := sessionFrom(r.Context())
	skipped, err := poker.InsertStories(r.Context(), a.pool, sess.ID, p.UserID, a.limits.StoriesPerSession, stories, true)
	var limit *poker.LimitError
	switch {
	case errors.As(err, &limit):
		writeJSON(w, http.StatusConflict, map[string]any{"error": fmt.Sprintf("only %d more stories fit in this session", limit.Fit), "fit": limit.Fit})
		return
	case errors.Is(err, store.ErrNotFacilitator):
		http.Error(w, `{"error":"only the facilitator can do that"}`, http.StatusForbidden)
		return
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
		return
	case err != nil:
		slog.Error("jira import failed", "error", err)
		http.Error(w, `{"error":"could not import"}`, http.StatusInternalServerError)
		return
	}
	if len(stories) > len(skipped) {
		a.broadcastState(r.Context(), sess.ID)
	}
	writeJSON(w, http.StatusOK, map[string]any{"imported": len(stories) - len(skipped), "skipped": append([]string{}, skipped...), "missing": missingKeys(keys, issues)})
}
