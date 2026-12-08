package api

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"sync"
	"time"

	"github.com/lets-parley/parley/internal/httprequest"
)

// emoteChannel carries seat emotes between replicas. The payload is
// "<instance> <session> <user> <emote>"; every field is space-free (ids and a
// name from seatEmotes), and the receiver re-checks the name before sending.
const emoteChannel = "parley_emote"

// seatEmotes is the fixed set a seat may show. Anything else is refused, so
// the frame never carries caller-chosen text.
var seatEmotes = map[string]bool{
	"thumbs-up": true,
	"party":     true,
	"laugh":     true,
	"thinking":  true,
	"heart":     true,
}

// emoteInterval is the least time between one person's emotes in one room.
const emoteInterval = time.Second

// emoteLimiter spaces out one person's emotes in one room.
//
// Per pod, in memory. With N replicas a client spread across them
// could send up to N per interval; an emote is a cosmetic, unstored frame, so
// that ceiling is accepted. Move it to Postgres (like attemptLimiter) if it
// ever matters.
type emoteLimiter struct {
	mu        sync.Mutex
	last      map[string]time.Time
	nextSweep time.Time
}

func (l *emoteLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.last == nil {
		l.last = map[string]time.Time{}
	}
	if t, ok := l.last[key]; ok && now.Sub(t) < emoteInterval {
		return false
	}
	// A sweep once the map is large, at most once per interval.
	if len(l.last) > 10_000 && !now.Before(l.nextSweep) {
		l.nextSweep = now.Add(emoteInterval)
		for k, t := range l.last {
			if now.Sub(t) >= emoteInterval {
				delete(l.last, k)
			}
		}
	}
	l.last[key] = now
	return true
}

// handleEmote shows a reaction over the caller's seat. Nothing is written: it
// is sent to this replica's sockets and, through emoteChannel, to the others'.
func (a *app) handleEmote(w http.ResponseWriter, r *http.Request) {
	sess := sessionFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	var body struct {
		Emote string `json:"emote"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if !seatEmotes[body.Emote] {
		http.Error(w, `{"error":"unknown emote"}`, http.StatusBadRequest)
		return
	}
	if !a.emotes.allow(sess.ID+" "+p.UserID, time.Now()) {
		http.Error(w, `{"error":"too many emotes"}`, http.StatusTooManyRequests)
		return
	}
	a.broadcastEmote(sess.ID, p.UserID, body.Emote)
	a.notifyEmote(r.Context(), sess.ID, p.UserID, body.Emote)
	w.WriteHeader(http.StatusNoContent)
}

// broadcastEmote sends the emote event to this replica's sockets in the room.
// Guests get the same frame: a user id and a name from the fixed set.
func (a *app) broadcastEmote(sessionID, userID, emote string) {
	type frame struct {
		UserID string `json:"userId"`
		Emote  string `json:"emote"`
	}
	msg, err := json.Marshal(struct {
		Emote frame `json:"emote"`
	}{frame{userID, emote}})
	if err != nil {
		slog.Error("could not encode an emote frame", "session", sessionID, "error", err)
		return
	}
	a.hub.Broadcast(sessionID, msg)
}

// notifyEmote is best-effort like notify: a lost emote costs nothing.
func (a *app) notifyEmote(ctx context.Context, sessionID, userID, emote string) {
	payload := a.instanceID + " " + sessionID + " " + userID + " " + emote
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", emoteChannel, payload); err != nil {
		slog.Error("could not notify other replicas of an emote", "session", sessionID, "error", err)
	}
}
