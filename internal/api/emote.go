package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"net/http"
	"strconv"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/store"
)

// emoteChannel carries seat emotes and throws between replicas. The payload is
// "<instance> <session> <user> <emote> <to> <id>", with "-" for no target;
// every field is space-free (ids and a name from seatEmotes), and the receiver
// re-checks the name before sending.
const emoteChannel = "parley_emote"

// seatEmotes is the fixed set a seat may show or throw. Anything else is
// refused, so the frame never carries caller-chosen text.
var seatEmotes = map[string]bool{
	"thumbs-up": true,
	"party":     true,
	"laugh":     true,
	"thinking":  true,
	"heart":     true,
}

// bucketRule is a token bucket: up to burst at once, refilled one per every.
type bucketRule struct {
	burst float64
	every time.Duration
}

// The four emote buckets. A self emote spends sender and room only; a throw
// spends all four. The target bucket is what bounds harassment: senders
// rotating under their pair budgets still land one throw per 3s on one person.
var emoteRules = [4]bucketRule{
	{3, 1500 * time.Millisecond}, // sender: session + user
	{2, 5 * time.Second},         // pair: session + sender + target
	{3, 3 * time.Second},         // target: session + target
	{30, 100 * time.Millisecond}, // room: session
}

var emoteLimitNames = [4]string{"sender", "pair", "target", "room"}

// emoteBucketCap bounds each bucket map. A key beyond it gets no bucket of its
// own and is limited by the room bucket alone (fails closed to the room).
const emoteBucketCap = 10_000

// emoteSweepEvery is how often full (idle) buckets are dropped.
const emoteSweepEvery = 30 * time.Second

type bucket struct {
	tokens float64
	at     time.Time
}

func (b *bucket) refill(r bucketRule, now time.Time) {
	b.tokens = math.Min(r.burst, b.tokens+float64(now.Sub(b.at))/float64(r.every))
	b.at = now
}

// emoteLimiter holds the emote buckets.
//
// Per pod, in memory. With N replicas every ceiling is N times higher; an
// emote is a cosmetic, unstored frame, so that is accepted. Move it to
// Postgres (like attemptLimiter) if it ever matters.
type emoteLimiter struct {
	mu        sync.Mutex
	maps      [4]map[string]*bucket
	nextSweep time.Time
}

// allow spends one token from each bucket that applies, or none if any is
// empty. It returns the refusing bucket's name and how long until it has a
// token; an empty name means allowed.
func (l *emoteLimiter) allow(session, from, to string, now time.Time) (string, time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !now.Before(l.nextSweep) {
		l.nextSweep = now.Add(emoteSweepEvery)
		for i, m := range l.maps {
			for k, b := range m {
				if b.refill(emoteRules[i], now); b.tokens >= emoteRules[i].burst {
					delete(m, k)
				}
			}
		}
	}
	keys := [4]string{session + " " + from, "", "", session}
	if to != "" {
		keys[1], keys[2] = session+" "+from+" "+to, session+" "+to
	}
	got := make([]*bucket, 0, 4)
	for i, key := range keys {
		if key == "" {
			continue
		}
		if l.maps[i] == nil {
			l.maps[i] = map[string]*bucket{}
		}
		b, ok := l.maps[i][key]
		if !ok {
			if len(l.maps[i]) >= emoteBucketCap {
				if i == 3 {
					return "room", time.Second
				}
				continue
			}
			b = &bucket{tokens: emoteRules[i].burst, at: now}
			l.maps[i][key] = b
		}
		b.refill(emoteRules[i], now)
		if b.tokens < 1 {
			return emoteLimitNames[i], time.Duration((1 - b.tokens) * float64(emoteRules[i].every))
		}
		got = append(got, b)
	}
	for _, b := range got {
		b.tokens--
	}
	return "", 0
}

// notInRoom is the one answer for an absent, unknown, spectating or malformed
// target, byte for byte, so the cause cannot be told apart.
const notInRoom = `{"error":"not in this room"}`

// handleEmote shows a reaction over the caller's seat, or throws it at
// another person in the room. Nothing is written: it is sent to this
// replica's sockets and, through emoteChannel, to the others'. A throw costs
// two reads: the thrower's seat, then the target's presence and opt-out together.
func (a *app) handleEmote(w http.ResponseWriter, r *http.Request) {
	sess := sessionFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	var body struct {
		Emote string `json:"emote"`
		To    string `json:"to"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if !seatEmotes[body.Emote] {
		http.Error(w, `{"error":"unknown emote"}`, http.StatusBadRequest)
		return
	}
	to := body.To
	if to == p.UserID {
		to = ""
	}
	if to != "" && !sess.ThrowsEnabled {
		http.Error(w, throwsOff, http.StatusForbidden)
		return
	}
	if to != "" {
		// A throw comes from a live seat: someone with no seat here (absent,
		// spectating) cannot aim at anyone, and learns nothing about the target.
		// Self emotes keep their access.
		seated, _, err := a.presence.ThrowTarget(r.Context(), sess.ID, p.UserID)
		if err != nil {
			slog.Error("could not read a thrower's seat", "session", sess.ID, "error", err)
			http.Error(w, `{"error":"could not throw"}`, http.StatusInternalServerError)
			return
		}
		if !seated {
			http.Error(w, `{"error":"take a seat to throw"}`, http.StatusForbidden)
			return
		}
		present, accepts, err := a.presence.ThrowTarget(r.Context(), sess.ID, to)
		if err != nil {
			slog.Error("could not read a throw target", "session", sess.ID, "error", err)
			http.Error(w, `{"error":"could not throw"}`, http.StatusInternalServerError)
			return
		}
		if !present {
			http.Error(w, notInRoom, http.StatusNotFound)
			return
		}
		// Only after presence: the opt-out is already in the envelope for
		// everyone who can see this person, so the 403 tells them nothing new.
		if !accepts {
			http.Error(w, `{"error":"not taking throws"}`, http.StatusForbidden)
			return
		}
	}
	if limit, wait := a.emotes.allow(sess.ID, p.UserID, to, time.Now()); limit != "" {
		w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
		http.Error(w, `{"error":"too many emotes","limit":"`+limit+`"}`, http.StatusTooManyRequests)
		return
	}
	var raw [8]byte
	_, _ = rand.Read(raw[:])
	id := hex.EncodeToString(raw[:])
	if to != "" {
		// The flag above is the middleware's snapshot. A throw is accepted
		// only under a share lock on the room's row, re-reading the switch,
		// and its replica notice is sent in that transaction, so delivery
		// happens at commit. The toggle's UPDATE waits for the lock: a throw
		// accepted before the toggle commits may still be delivered, and none
		// is accepted after it.
		off, ended, err := a.acceptThrow(r.Context(), sess.ID, p.UserID, body.Emote, to, id)
		switch {
		case err != nil:
			slog.Error("could not accept a throw", "session", sess.ID, "error", err)
			http.Error(w, `{"error":"could not throw"}`, http.StatusInternalServerError)
			return
		case ended:
			http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
			return
		case off:
			http.Error(w, throwsOff, http.StatusForbidden)
			return
		}
		a.broadcastEmote(sess.ID, p.UserID, body.Emote, to, id, true)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	a.broadcastEmote(sess.ID, p.UserID, body.Emote, to, id, sess.ThrowsEnabled)
	a.notifyEmote(r.Context(), sess.ID, p.UserID, body.Emote, to, id, sess.ThrowsEnabled)
	w.WriteHeader(http.StatusNoContent)
}

// broadcastEmote sends the emote event to this replica's sockets in the room.
// Guests get the same frame: user ids, an event id and a name from the fixed
// set. `to` is omitted for a self emote. throwsOn is the room's switch as the
// server read it when it accepted the emote (under the share lock for a
// throw), so a shared screen can decide from the frame alone.
func (a *app) broadcastEmote(sessionID, userID, emote, to, id string, throwsOn bool) {
	type frame struct {
		ID       string `json:"id"`
		UserID   string `json:"userId"`
		Emote    string `json:"emote"`
		To       string `json:"to,omitempty"`
		ThrowsOn bool   `json:"throwsOn"`
	}
	msg, err := json.Marshal(struct {
		Emote frame `json:"emote"`
	}{frame{id, userID, emote, to, throwsOn}})
	if err != nil {
		slog.Error("could not encode an emote frame", "session", sessionID, "error", err)
		return
	}
	a.hub.Broadcast(sessionID, msg)
}

const throwsOff = `{"error":"throws are off in this room"}`

// acceptThrow re-reads the room's switch and whether it has ended under a
// share lock and, if the throw may go ahead, sends the replica notice in the
// same transaction. ended or off report a refusal; nothing is sent then.
func (a *app) acceptThrow(ctx context.Context, sessionID, userID, emote, to, id string) (off, ended bool, err error) {
	tx, err := a.pool.Begin(ctx)
	if err != nil {
		return false, false, err
	}
	defer tx.Rollback(ctx)
	var on bool
	if err := tx.QueryRow(ctx,
		"select throws_enabled, ended_at is not null from sessions where id = $1 for share", sessionID,
	).Scan(&on, &ended); err != nil {
		return false, false, err
	}
	if ended || !on {
		return !on, ended, nil
	}
	payload := a.instanceID + " " + sessionID + " " + userID + " " + emote + " " + to + " " + id + " on"
	if _, err := tx.Exec(ctx, "select pg_notify($1, $2)", emoteChannel, payload); err != nil {
		return false, false, err
	}
	return false, false, tx.Commit(ctx)
}

// notifyEmote is best-effort like notify: a lost emote costs nothing. The id
// is minted once, at the origin; receivers carry it and never mint one.
func (a *app) notifyEmote(ctx context.Context, sessionID, userID, emote, to, id string, throwsOn bool) {
	if to == "" {
		to = "-"
	}
	on := "off"
	if throwsOn {
		on = "on"
	}
	payload := a.instanceID + " " + sessionID + " " + userID + " " + emote + " " + to + " " + id + " " + on
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", emoteChannel, payload); err != nil {
		slog.Error("could not notify other replicas of an emote", "session", sessionID, "error", err)
	}
}

var errNotSeated = errors.New("not seated in this session")

// handleThrowPref sets whether others may throw at the caller in this room.
// It writes only the caller's own row, never an id from the body.
func (a *app) handleThrowPref(w http.ResponseWriter, r *http.Request) {
	sess := sessionFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	var body struct {
		AcceptsThrows *bool `json:"acceptsThrows"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if body.AcceptsThrows == nil {
		http.Error(w, `{"error":"acceptsThrows is required"}`, http.StatusBadRequest)
		return
	}
	err := a.sessions.WithActiveSession(r.Context(), sess.ID, p.UserID, false,
		func(tx pgx.Tx, locked store.Session) error {
			tag, err := tx.Exec(r.Context(),
				"update session_participants set accepts_throws = $3 where session_id = $1 and user_id = $2",
				locked.ID, p.UserID, *body.AcceptsThrows)
			if err != nil {
				return err
			}
			if tag.RowsAffected() == 0 {
				return errNotSeated
			}
			_, err = tx.Exec(r.Context(), "update sessions set version = version + 1 where id = $1", locked.ID)
			return err
		})
	switch {
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
		return
	case errors.Is(err, errNotSeated):
		http.Error(w, `{"error":"join the room first"}`, http.StatusConflict)
		return
	case err != nil:
		http.Error(w, `{"error":"could not update throws"}`, http.StatusInternalServerError)
		return
	}
	a.broadcastState(r.Context(), sess.ID)
	w.WriteHeader(http.StatusNoContent)
}

// handleThrowsEnabled is the facilitator's switch for throws in the whole
// room. Self emotes are unaffected; the emote route refuses throws while off.
// Authority and the room's state are re-checked under the row lock, so a
// request authorized before a transfer or a close commits writes nothing.
func (a *app) handleThrowsEnabled(w http.ResponseWriter, r *http.Request) {
	sess := sessionFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	var body struct {
		Enabled *bool `json:"enabled"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	if body.Enabled == nil {
		http.Error(w, `{"error":"enabled is required"}`, http.StatusBadRequest)
		return
	}
	err := a.sessions.WithActiveSession(r.Context(), sess.ID, p.UserID, true,
		func(tx pgx.Tx, locked store.Session) error {
			tag, err := tx.Exec(r.Context(),
				"update sessions set throws_enabled = $2, version = version + 1 where id = $1",
				locked.ID, *body.Enabled)
			if err == nil && tag.RowsAffected() != 1 {
				return fmt.Errorf("throws switch updated %d rows", tag.RowsAffected())
			}
			return err
		})
	switch {
	case errors.Is(err, store.ErrNotFacilitator):
		http.Error(w, `{"error":"only the facilitator can do that"}`, http.StatusForbidden)
		return
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
		return
	case errors.Is(err, store.ErrNoSession):
		http.Error(w, `{"error":"no such session"}`, http.StatusNotFound)
		return
	case err != nil:
		slog.Error("could not set throws", "session", sess.ID, "error", err)
		http.Error(w, `{"error":"could not update throws"}`, http.StatusInternalServerError)
		return
	}
	a.broadcastState(r.Context(), sess.ID)
	w.WriteHeader(http.StatusNoContent)
}
