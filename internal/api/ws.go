package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"github.com/gorilla/websocket"

	"github.com/lets-parley/parley/internal/board"
	"github.com/lets-parley/parley/internal/hub"
	"github.com/lets-parley/parley/internal/store"
)

// handleWS authorizes and upgrades /ws?session=:id. Membership is enforced here
// exactly as on REST; the browser's same-origin policy does not cover
// WebSockets, so the Origin check is load-bearing.
func (a *app) handleWS(w http.ResponseWriter, r *http.Request) {
	// The upgrader checks Origin too, but only once the handler is ready to
	// upgrade. Check it first: a WebSocket connect is a GET, and everything
	// below it — the token touch included — must be out of reach of a
	// cross-origin page.
	if o := r.Header.Get("Origin"); o != "" && o != a.allowedOrigin {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	// A token in the URL would land in access logs and browser history; an
	// embedded frame sends it as a subprotocol instead.
	p, ok := PrincipalFrom(r.Context())
	if !ok || r.URL.Query().Has("token") {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	// Connecting is deliberate first-party use, so it renews the idle window
	// even though the upgrade request is a GET.
	tokenSession, err := a.users.ResolveToken(r.Context(), []byte(p.TokenID), true)
	if errors.Is(err, store.ErrNoUser) {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "could not validate session", http.StatusInternalServerError)
		return
	}
	if tokenSession.User.ID != p.UserID {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	sessionID := r.URL.Query().Get("session")
	sess, err := a.sessions.ByID(r.Context(), sessionID)
	if errors.Is(err, store.ErrNoSession) || sessionID == "" {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, "could not load session", http.StatusInternalServerError)
		return
	}
	allowed, err := a.canEnterSession(r.Context(), p, sess)
	if err != nil {
		slog.Error("checking session membership", "session", sess.ID, "error", err)
		http.Error(w, "could not load session", http.StatusInternalServerError)
		return
	}
	if !allowed {
		http.Error(w, "no such session", http.StatusNotFound)
		return
	}

	// Build the envelope before claiming a slot. BuildEnvelope, RedactForGuest
	// and json.Marshal can panic; chi's Recoverer would swallow that after a
	// reservation and leave the token locked until restart. Work that does not
	// need the slot happens first so those panics never hold one.
	env, err := a.kinds.BuildEnvelope(r.Context(), a.pool, a.presence, a.sessions, sess.ID)
	var initial []byte
	if err == nil {
		if p.IsLinkGuest() {
			env = env.RedactForGuest(p.UserID)
		}
		initial, _ = json.Marshal(env)
	}

	// The cap is claimed before the upgrade, so a client already holding its
	// allowance is told so in a response it can read rather than being handed
	// a socket that closes on it. The reservation belongs to the connection
	// from AttachAuthenticated onwards, which returns it on every close path.
	if !a.hub.ReserveToken(string(p.TokenID)) {
		http.Error(w, `{"error":"too many open connections for this session"}`, http.StatusTooManyRequests)
		return
	}
	owned := false
	defer func() {
		if !owned {
			a.hub.ReleaseToken(string(p.TokenID))
		}
	}()

	upgrader := websocket.Upgrader{
		Subprotocols: []string{embedWSProtocol},
		CheckOrigin: func(r *http.Request) bool {
			o := r.Header.Get("Origin")
			return o == "" || o == a.allowedOrigin
		},
	}
	ws, err := upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	a.hub.AttachAuthenticated(ws, sess.ID, p.UserID, initial, hub.SessionAuth{
		TokenID: string(p.TokenID), SpaceID: sess.SpaceID, ExpiresAt: tokenSession.ExpiresAt,
		Guest: p.IsLinkGuest(), TokenReserved: true, Cursors: sess.Kind == board.Name,
	})
	owned = true
}

// cursorsOpen is hub.CursorsOpen: a board that is live and not frozen. A
// payload that does not say so is closed.
func cursorsOpen(state []byte) bool {
	var env struct {
		EndedAt *time.Time `json:"endedAt"`
		State   struct {
			Frozen *bool `json:"frozen"`
		} `json:"state"`
	}
	return json.Unmarshal(state, &env) == nil && env.EndedAt == nil && env.State.Frozen != nil && !*env.State.Frozen
}
