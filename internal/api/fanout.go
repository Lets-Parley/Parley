package api

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/recovery"
)

// notifyChannel carries session ids between replicas. The payload is only an id
// and the sender's instance with an optional timestamp. Each replica rebuilds
// the envelope from the database, so no session state ever crosses the wire and the 8KB
// payload cap is never in play.
const notifyChannel = "parley_session"

// revokeChannel carries session-token revocations between replicas. Ending a
// session deletes the token row on the replica that served the request, but the
// WebSockets it authenticated are held wherever their clients happened to land,
// and each replica's hub can only close its own. Without this, a logout leaves
// an authenticated socket live on every other replica until that connection's
// revalidate poll catches up.
//
// A channel of its own rather than a typed prefix on notifyChannel: that
// payload is parsed as "<instance> <session id>", so anything else sent down it
// is silently misread as a session id — including by an older replica still
// running mid-rolling-update, which would never learn to expect a prefix.
//
// The payload is the token *hash*, never the token itself. The hash is what the
// hub keys connections on, and it is useless as a credential. Note that a
// pg_notify payload is visible to anything able to LISTEN on this database —
// that is not a new exposure, since the same principal can already select the
// same hash out of the tokens table, but it is worth stating here rather than
// discovering later. The raw token (the cookie value) must never go on the wire.
const revokeChannel = "parley_revoke"

// memberRevokeChannel carries org-membership revocations between replicas.
//
// It is a separate channel from revokeChannel rather than a reuse of it
// because the two are keyed on different things: that one names a session
// token, this one names a space and a user. Nothing about an org revoke identifies which
// tokens the person holds, and enumerating them would put credential material
// on a channel anything able to LISTEN on this database can read.
//
// Without it, a revoked member's socket survives on every replica other than
// the one that served the revoke until that connection's revalidation tick
// notices the membership row is gone — at most hub's maxRevalidate, 30s. The
// payload is the user id, which is not a credential and is already visible to
// every participant in any room they are in.
const memberRevokeChannel = "parley_member_revoke"

// participantRemoveChannel carries a facilitator's room removal between
// replicas. Without it a removal is a no-op for anyone whose socket landed on
// another pod: the presence row is written per replica, so the delete only
// reaches the one that served the request, and no hub but that one holds the
// socket. Unlike a membership revocation there is no membership row whose
// absence a revalidation tick would later notice — the person is still a member
// of the space — so nothing else would ever close it.
//
// The payload is "<instance> <session> <user> <message>", and the message is
// last because it is the only field that may contain a space. It carries
// nothing a participant in the room cannot already see.
const participantRemoveChannel = "parley_participant_remove"

// pluginChannel tells the other replicas that plugin lifecycle state changed.
// The payload is "<instance> reconcile" and is never trusted: a receiver only
// re-reads the database, so a forged notification costs one reconcile.
const pluginChannel = "parley_plugin"

// listenerBackoffMax caps the reconnect delay. A replica that cannot listen is
// a replica whose clients silently stop receiving other people's votes, so it
// retries hard rather than politely.
const listenerBackoffMax = 30 * time.Second

// instanceID distinguishes this process from its replicas. It exists so the
// replica that handled a mutation can ignore the echo of its own notification
// instead of sending every client the same frame twice.
func newInstanceID() string {
	raw := make([]byte, 8)
	if _, err := rand.Read(raw); err != nil {
		panic(err) // crypto/rand does not fail; it panics.
	}
	return hex.EncodeToString(raw)
}

// notify tells the other replicas that a session changed.
//
// A failed send can be retried because peers rebuild the current snapshot.
func (a *app) notify(ctx context.Context, sessionID string) bool {
	sender := a.instanceID
	if a.metrics != nil {
		// Keep the room id in the second field for listeners from older versions.
		sender += "@" + strconv.FormatInt(time.Now().UnixNano(), 10)
	}
	_, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", notifyChannel, sender+" "+sessionID)
	if err != nil {
		slog.Error("could not notify other replicas of a session change",
			"session", sessionID, "error", err)
		return false
	}
	return true
}

// notifyRevoke tells the other replicas to drop every WebSocket authenticated
// by this token.
//
// Best-effort, exactly like notify: by the time this runs the token row is
// already deleted and the user's logout has succeeded, so a failure here must
// not turn a successful logout into a 500. The cost of a lost notification is
// bounded — a remote socket stays up until its next revalidate poll (at most
// hub's maxRevalidate, 30s), which is the documented fallback. The same applies
// to a notification sent while a replica's listener is reconnecting: Postgres
// does not queue for a session that is not listening, so it is simply missed,
// and revalidate is what closes the gap. A durable queue would buy at most
// those few seconds and cost a lot more than it is worth.
func (a *app) notifyRevoke(ctx context.Context, tokenHash []byte) {
	// Hex, not the raw bytes: a notification payload is text, and a hash is not.
	payload := a.instanceID + " " + hex.EncodeToString(tokenHash)
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", revokeChannel, payload); err != nil {
		// No token material in the log line; the failure itself is the news.
		slog.Error("could not notify other replicas of a session revocation", "error", err)
	}
}

// notifyMemberRevoke tells the other replicas to drop the WebSockets this user
// holds in one space. Best-effort for the same reason as notify and
// notifyRevoke: the revocation itself has already committed, and the bounded
// cost of a lost notification is one remote socket living until its next
// revalidation tick.
func (a *app) notifyMemberRevoke(ctx context.Context, spaceID, userID string) {
	payload := a.instanceID + " " + spaceID + " " + userID
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", memberRevokeChannel, payload); err != nil {
		slog.Error("could not notify other replicas of an org membership revocation", "error", err)
	}
}

// notifyParticipantRemoved tells the other replicas to close the sockets this
// person holds in one room. Best-effort for the same reason as the other
// notifications: the removal itself has already happened here, and a failure
// must not turn it into a 500. The bounded cost of a lost notification is a
// socket on another replica living until its own presence row ages out.
func (a *app) notifyParticipantRemoved(ctx context.Context, sessionID, userID, message string) {
	payload := a.instanceID + " " + sessionID + " " + userID + " " + message
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", participantRemoveChannel, payload); err != nil {
		slog.Error("could not notify other replicas of a participant removal",
			"session", sessionID, "error", err)
	}
}

// broadcastKick tells everyone still in the room that somebody was removed
// from it, as an event rather than as state.
//
// It cannot be inferred from the envelope. The removal deletes the person's
// session_participants row, but a vote they already cast keeps them in
// `participants`, and either way the next envelope only shows them gone —
// indistinguishable from closing a laptop. The client needs the difference to
// play the kick rather than a quiet departure, and this frame is that
// difference.
//
// The payload deliberately carries no message: the facilitator's words are
// for the person who was removed, and travel on their close frame alone.
//
// Sent per replica, by whichever one is holding the sockets: the local handler
// calls it for its own clients and the LISTEN path calls it for theirs, so
// every socket in the room hears it exactly once.
func (a *app) broadcastKick(sessionID, userID string) {
	msg, err := json.Marshal(struct {
		Kick struct {
			UserID string `json:"userId"`
		} `json:"kick"`
	}{Kick: struct {
		UserID string `json:"userId"`
	}{UserID: userID}})
	if err != nil {
		slog.Error("could not encode a room removal frame", "session", sessionID, "error", err)
		return
	}
	a.hub.Broadcast(sessionID, msg)
}

// listen keeps a dedicated connection parked on LISTEN and rebroadcasts what it
// hears to this replica's own clients.
//
// The connection is its own, not one borrowed from the pool: a LISTEN is bound
// to one backend session, so a pooled connection handed back out would take the
// subscription with it — and holding one parked would deadlock pool.Close.
func (a *app) listen(ctx context.Context) {
	a.listenLoop(ctx, a.listenOnce)
}

// errListenerPanic is what a recovered panic looks like to the reconnect loop:
// a dropped listener, reconnected on the usual backoff.
var errListenerPanic = errors.New("the session notification listener panicked")

// listenLoop is listen with its one subscription pass injected, so a test can
// make the pass panic without a database.
func (a *app) listenLoop(ctx context.Context, once func(context.Context) error) {
	backoff := time.Second
	for ctx.Err() == nil {
		err := guardedListen(ctx, once)
		if err != nil && ctx.Err() == nil {
			a.listenerUp.Store(false)
			a.metrics.incListenerReconnects()
			slog.Error("session notification listener dropped, reconnecting",
				"error", err, "backoff", backoff.String())
			select {
			case <-ctx.Done():
				return
			case <-time.After(backoff):
			}
			if backoff *= 2; backoff > listenerBackoffMax {
				backoff = listenerBackoffMax
			}
			continue
		}
		backoff = time.Second
	}
}

// guardedListen contains a panic in the subscription pass. Without it the
// listener is a bare goroutine, so a malformed payload from another replica
// would end this process rather than this connection.
func guardedListen(ctx context.Context, once func(context.Context) error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			recovery.Log(r, "session notification listener")
			err = errListenerPanic
		}
	}()
	return once(ctx)
}

func (a *app) listenOnce(ctx context.Context) error {
	// A connection of its own, dialed outside the pool rather than borrowed
	// from it. Borrowing deadlocks shutdown: pool.Close waits for every
	// connection to come back, and this one is parked in WaitForNotification
	// waiting for a notification that will never arrive because the process is
	// going away. It also keeps the listener from spending one of the pool's
	// (10) connections for the life of the replica.
	conn, err := pgx.ConnectConfig(ctx, a.pool.Config().ConnConfig.Copy())
	if err != nil {
		return err
	}
	defer func() {
		// Not ctx: by the time this runs ctx is usually the reason we are
		// closing, and a canceled context closes nothing.
		closeCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		if err := conn.Close(closeCtx); err != nil {
			// Worth seeing: a run of these during listener churn means backends
			// are being left behind on the server.
			slog.Warn("could not close the session notification connection", "error", err)
		}
	}()

	// Both channels on the one dedicated connection: a second parked connection
	// would double the idle backends for no gain.
	for _, channel := range []string{notifyChannel, revokeChannel, memberRevokeChannel, participantRemoveChannel, pluginChannel, emoteChannel} {
		if _, err := conn.Exec(ctx, "listen "+channel); err != nil {
			return err
		}
	}
	a.listenerUp.Store(true)
	// Cleared here as well as in listen's error branch, because a clean
	// shutdown cancels the context and returns without taking that branch —
	// leaving the replica claiming to be listening after it has stopped.
	defer a.listenerUp.Store(false)

	// Postgres does not queue notifications for a session that is not listening,
	// so everything sent while this replica was reconnecting is simply gone. Pull
	// the current state for every room still held here, or those clients sit on
	// stale state until somebody happens to touch the same session again.
	a.resyncLocalSessions(ctx)
	// A plugin change missed while reconnecting is caught the same way.
	a.requestPluginReconcile()

	for {
		n, err := conn.WaitForNotification(ctx)
		if err != nil {
			return err
		}
		from, rest, ok := strings.Cut(n.Payload, " ")
		if !ok {
			slog.Warn("ignoring malformed notification", "channel", n.Channel)
			continue
		}
		// The originating replica delivers through its own local path.
		// Acting on the echo would double its updates and disconnects.
		var sent string
		if n.Channel == notifyChannel {
			from, sent, _ = strings.Cut(from, "@")
		}
		if from == a.instanceID {
			continue
		}
		switch n.Channel {
		case notifyChannel:
			a.metrics.observeNotificationArrival(sent)
			a.deliverRoom(ctx, rest, roomSnapshot)
		case pluginChannel:
			a.requestPluginReconcile()
		case revokeChannel:
			tokenHash, err := hex.DecodeString(rest)
			if err != nil {
				slog.Warn("ignoring malformed revocation notification", "error", err)
				continue
			}
			a.hub.DisconnectToken(string(tokenHash))
		case memberRevokeChannel:
			spaceID, userID, ok := strings.Cut(rest, " ")
			if !ok {
				slog.Warn("ignoring malformed membership revocation notification")
				continue
			}
			a.hub.DisconnectSpaceMember(spaceID, userID)
		case emoteChannel:
			// session user emote to id on|off [ang spd], with "-" for no
			// target. A replica on the previous version sends no on|off: that
			// is delivered as on, its behavior before the switch rode the
			// frame. A flicked throw adds ang and spd, re-clamped here.
			parts := strings.Fields(rest)
			if len(parts) == 5 {
				parts = append(parts, "on")
			}
			var fl *flick
			if len(parts) == 8 {
				ang, errA := strconv.Atoi(parts[6])
				spd, errS := strconv.Atoi(parts[7])
				if errA != nil || errS != nil {
					slog.Warn("ignoring malformed emote notification")
					continue
				}
				fl, parts = (&flick{ang, spd}).clamped(), parts[:6]
			}
			if len(parts) != 6 || !seatEmotes[parts[2]] || (parts[5] != "on" && parts[5] != "off") {
				slog.Warn("ignoring malformed emote notification")
				continue
			}
			to := parts[3]
			if to == "-" {
				to, fl = "", nil
			}
			a.broadcastEmote(parts[0], parts[1], parts[2], to, parts[4], parts[5] == "on", fl)
		case participantRemoveChannel:
			sessionID, rest, ok := strings.Cut(rest, " ")
			if !ok {
				slog.Warn("ignoring malformed participant removal notification")
				continue
			}
			// The message is optional and may itself contain spaces, so this
			// cut is allowed to find nothing.
			userID, message, _ := strings.Cut(rest, " ")
			if userID == "" {
				slog.Warn("ignoring malformed participant removal notification")
				continue
			}
			// This replica holds its own presence row for anyone connected
			// here; closing the socket runs OnDisconnect, which clears it.
			a.hub.DisconnectSessionMember(sessionID, userID, message)
			a.broadcastKick(sessionID, userID)
		}
	}
}

// pluginsChanged is Host.OnChange: reconcile here, synchronously, so the
// caller's next request already sees the change, then tell every other
// replica. Detached from the request, which may be gone by now; the write it
// follows has already committed.
func (a *app) pluginsChanged(ctx context.Context) {
	ctx = context.WithoutCancel(ctx)
	if err := a.pluginHost.ReconcileKinds(ctx); err != nil {
		slog.Error("could not reconcile the plugin session kinds", "error", err)
		// This replica ignores its own notification, so nothing else would
		// ever retry it.
		a.requestPluginReconcile()
	}
	if _, err := a.pool.Exec(ctx, "select pg_notify($1, $2)", pluginChannel, a.instanceID+" reconcile"); err != nil {
		slog.Warn("could not notify the other replicas of a plugin change", "error", err)
	}
}

// requestPluginReconcile never blocks the listener: a reconcile already
// queued will read everything this one would have.
func (a *app) requestPluginReconcile() {
	if a.pluginReconcile == nil {
		return
	}
	select {
	case a.pluginReconcile <- struct{}{}:
	default:
	}
}

// runPluginReconcile is the single flight. Router runs it on the background
// WaitGroup, so Shutdown waits for it before the pool closes.
// A failed reconcile is retried on a growing backoff, up to
// pluginReconcileRetries times; the next change starts the count again.
func (a *app) runPluginReconcile(ctx context.Context) {
	failures := 0
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.pluginReconcile:
		}
		err := a.pluginHost.ReconcileKinds(ctx)
		if err == nil || ctx.Err() != nil {
			failures = 0
			continue
		}
		slog.Error("could not reconcile the plugin session kinds", "error", err)
		if failures++; failures > pluginReconcileRetries {
			failures = 0
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(time.Duration(failures) * pluginReconcileBackoff):
		}
		a.requestPluginReconcile()
	}
}

const (
	pluginReconcileRetries = 5
	pluginReconcileBackoff = 500 * time.Millisecond
)

// resyncLocalSessions rebuilds and pushes state for every room this replica
// holds, without notifying anyone else — the other replicas did not miss
// anything, this one did.
func (a *app) resyncLocalSessions(ctx context.Context) {
	for _, sessionID := range a.hub.Sessions() {
		a.deliverRoom(ctx, sessionID, roomSnapshot)
	}
}

// listenerHealthy reports whether this replica is currently subscribed.
//
// /readyz consults it, which matters more than it looks: the pool can be
// perfectly healthy while the listener is dead, and in that state the replica
// serves requests and holds WebSockets but never learns about anything
// happening on another pod. Without this the failure is invisible — the pod
// stays Ready, `helm test` passes, and rooms silently split.
//
// Reported the moment it drops, with no grace period of its own: the probe
// already supplies one (a readiness failureThreshold of 3 at 5s apart is ~15s),
// and a transient drop is back inside a second or two on the first backoff. A
// second timer here would only make a real outage take longer to show up.
//
// Note this also gates the container HEALTHCHECK, which calls /readyz. A
// replica that cannot listen for longer than the probe tolerates leaves the
// Service — correct when there are peers to be out of step with, and a
// deliberate trade at one replica, where the pool being fine while the listener
// is not means something is genuinely wrong with the database connection.
func (a *app) listenerHealthy() bool {
	return a.listenerUp.Load()
}
