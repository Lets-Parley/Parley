package api

import (
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/jira"
)

const (
	jiraFlowCookie = "parley_jira_connect"
	jiraFlowTTL    = 10 * time.Minute
)

type jiraFlow struct {
	State   string `json:"s"`
	Expires int64  `json:"e"`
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
	flow := jiraFlow{State: randomToken(), Expires: a.now().Add(jiraFlowTTL).Unix()}
	blob, _ := json.Marshal(flow)
	nonce, sealed, key, err := a.jira.Secrets.Cipher.Seal(jiraStateAAD(p.UserID, org.ID), string(blob))
	if err != nil {
		http.Error(w, `{"error":"could not start the jira connection"}`, http.StatusInternalServerError)
		return
	}
	enc := base64.RawURLEncoding.EncodeToString
	a.setJiraFlowCookie(w, org.ID+"."+enc(nonce)+"."+enc(sealed)+"."+key, int(jiraFlowTTL.Seconds()))
	writeJSON(w, http.StatusOK, map[string]string{"url": a.jira.AuthCodeURL(flow.State)})
}

// readJiraFlow opens the flow cookie for the signed-in user, returning the
// org it was started for. Anything forged, foreign or expired is refused.
func (a *app) readJiraFlow(r *http.Request, userID string) (string, bool) {
	c, err := r.Cookie(jiraFlowCookie)
	if err != nil {
		return "", false
	}
	parts := strings.Split(c.Value, ".")
	if len(parts) != 4 {
		return "", false
	}
	nonce, err1 := base64.RawURLEncoding.DecodeString(parts[1])
	sealed, err2 := base64.RawURLEncoding.DecodeString(parts[2])
	if err1 != nil || err2 != nil {
		return "", false
	}
	plain, err := a.jira.Secrets.Cipher.OpenBound(parts[3], jiraStateAAD(userID, parts[0]), nonce, sealed)
	var flow jiraFlow
	if err != nil || json.Unmarshal([]byte(plain), &flow) != nil || a.now().Unix() > flow.Expires {
		return "", false
	}
	if subtle.ConstantTimeCompare([]byte(flow.State), []byte(r.URL.Query().Get("state"))) != 1 {
		return "", false
	}
	return parts[0], true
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
	orgID, ok := a.readJiraFlow(r, p.UserID)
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
	if err := a.jira.Connect(r.Context(), orgID, p.UserID, r.URL.Query().Get("code")); err != nil {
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
