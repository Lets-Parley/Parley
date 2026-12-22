package plugin

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// A plugin that owns a whole ceremony provides a session kind.
//
// The durable half is a session_kinds row: the foreign key sessions.kind points
// at it, so a room outlives the install that offered its kind and history stays
// resolvable. The row carries the org of the install that wrote it, so one
// org's ceremony is not on offer to every org on the instance.
//
// The live half is a session.Kind registered into the router's registry while
// the install is enabled, and unregistered when it is disabled or uninstalled.
// The kind's behavior is entirely the plugin's: its state payload and each of
// its actions is a call into the guest, contained by every guard the host
// already applies to a call.

// Guest exports a ceremony plugin answers. They follow on_event and on_job:
// the host calls, the guest answers, and nothing about the call is trusted.
const (
	// ExportSessionState builds the kind's client-safe state payload.
	ExportSessionState = "on_session_state"
	// ExportSessionAction handles one action of the kind.
	ExportSessionAction = "on_session_action"
)

// ActionDef is one entry in a plugin kind's dispatch table, as the manifest
// declares it. It is untrusted: the verb is screened by session.Registry,
// which refuses a GET or HEAD action because the cross-site guard exempts
// those verbs and an action is always a write.
type ActionDef struct {
	Name            string `json:"name"`
	Verb            string `json:"verb"`
	FacilitatorOnly bool   `json:"facilitatorOnly"`
}

// KindDef is one session kind a plugin provides.
type KindDef struct {
	IconPNG string      `json:"icon_png,omitempty"`
	Kind    string      `json:"kind"`
	Display string      `json:"display"`
	Actions []ActionDef `json:"actions"`
}

// ErrBadKindDef is a manifest declaring a ceremony the host will not accept.
// It is a refusal at install, which is the point: a name or a verb that only
// fails later shows up as a ceremony that installs, enables, and then cannot
// be used, which reads as a Parley bug rather than as a bad manifest.
var ErrBadKindDef = fmt.Errorf("that session kind declaration is not valid")

// kindNamePattern is what a kind or action name may be. It is the same shape a
// URL segment and a database key both want, and it is deliberately narrower
// than anything downstream needs: session_kinds.kind is a parameterized value
// and an action name is a map key, so this is not a defense against injection
// but against a manifest naming a ceremony nobody can type or read.
var kindNamePattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`)

// actionVerbs is the closed set an action may answer. GET and HEAD are absent
// because the cross-site guard exempts them and every action is a write —
// session.Registry refuses those two as well, and this refuses everything else
// at the same time. The check is on the canonical upper-case form: a manifest
// writing "get" used to slip past a comparison against http.MethodGet and then
// never match the dispatcher's exact comparison either, leaving a dead action
// rather than an exposed one.
var actionVerbs = map[string]bool{
	http.MethodPost: true, http.MethodPut: true,
	http.MethodPatch: true, http.MethodDelete: true,
}

// canonicalKinds screens and normalizes what a manifest declares, returning a
// copy. The install path calls it before the transaction opens, so a refused
// manifest writes nothing at all.
func canonicalKinds(defs []KindDef) ([]KindDef, error) {
	out := make([]KindDef, 0, len(defs))
	seen := map[string]bool{}
	for _, def := range defs {
		if !kindNamePattern.MatchString(def.Kind) {
			return nil, fmt.Errorf("%w: the kind name %q must be 1-64 characters of a-z, 0-9 and dashes", ErrBadKindDef, def.Kind)
		}
		if seen[def.Kind] {
			return nil, fmt.Errorf("%w: the kind %q is declared twice", ErrBadKindDef, def.Kind)
		}
		seen[def.Kind] = true
		if n := len(def.Display); n == 0 || n > 64 {
			return nil, fmt.Errorf("%w: the display name of %q must be 1-64 characters", ErrBadKindDef, def.Kind)
		}
		actions := make([]ActionDef, 0, len(def.Actions))
		names := map[string]bool{}
		for _, a := range def.Actions {
			if !kindNamePattern.MatchString(a.Name) {
				return nil, fmt.Errorf("%w: the action name %q of %q must be 1-64 characters of a-z, 0-9 and dashes", ErrBadKindDef, a.Name, def.Kind)
			}
			if names[a.Name] {
				return nil, fmt.Errorf("%w: %q declares the action %q twice", ErrBadKindDef, def.Kind, a.Name)
			}
			names[a.Name] = true
			a.Verb = strings.ToUpper(a.Verb)
			if !actionVerbs[a.Verb] {
				return nil, fmt.Errorf("%w: the action %q of %q answers %q, and an action may only answer POST, PUT, PATCH or DELETE", ErrBadKindDef, a.Name, def.Kind, a.Verb)
			}
			actions = append(actions, a)
		}
		def.Actions = actions
		out = append(out, def)
	}
	return out, nil
}

// KindRegistry is the router's session-kind registry, as the host uses it. It
// is an interface so this package does not need the router, and so a test can
// watch what was registered without one.
type KindRegistry interface {
	Register(k session.Kind) error
	Unregister(name string) error
	Sync(desired []session.Kind) error
	PluginKinds() []session.Kind
}

// seedKinds writes the session_kinds rows for an install, inside the install's
// own transaction: a plugin is never recorded as installed without the kinds it
// said it provides.
//
// A kind name is the primary key and so is instance-wide, because sessions.kind
// references it. A conflicting row is therefore either this org reinstalling a
// plugin it uninstalled — the row survives a retirement, and reinstalling
// un-retires it — or another org's kind of the same name, which is refused. An
// install cannot take over a kind it does not own.
func seedKinds(ctx context.Context, tx pgx.Tx, orgID, provider string, kinds []KindDef) error {
	for _, k := range kinds {
		actions, err := json.Marshal(k.Actions)
		if err != nil {
			return fmt.Errorf("recording the actions of %q: %w", k.Kind, err)
		}
		tag, err := tx.Exec(ctx, `
			insert into session_kinds (kind, provider, display, org_id, actions, icon_png)
			values ($1, $2, $3, $4, $5, $6)
			on conflict (kind) do update
			set display = excluded.display, actions = excluded.actions, icon_png = excluded.icon_png, retired_at = null
			where session_kinds.provider = excluded.provider
			  and session_kinds.org_id is not distinct from excluded.org_id`,
			k.Kind, provider, k.Display, orgID, actions, k.IconPNG)
		if err != nil {
			return fmt.Errorf("recording the session kind %q: %w", k.Kind, err)
		}
		if tag.RowsAffected() == 0 {
			return fmt.Errorf("%w: %s", ErrKindTaken, k.Kind)
		}
	}
	return nil
}

// syncKinds writes the kinds this version provides and retires any this
// provider previously offered that the new package no longer declares. It
// belongs in the same transaction as the version bump: an upgrade that
// records a new version without the new kinds is a silent drop.
func syncKinds(ctx context.Context, tx pgx.Tx, orgID, provider string, kinds []KindDef) error {
	if err := seedKinds(ctx, tx, orgID, provider, kinds); err != nil {
		return err
	}
	names := make([]string, len(kinds))
	for i, k := range kinds {
		names[i] = k.Kind
	}
	if _, err := tx.Exec(ctx, `
		update session_kinds set retired_at = now()
		where retired_at is null
		  and provider = $1
		  and org_id is not distinct from $2
		  and not (kind = any($3::text[]))`,
		provider, orgID, names); err != nil {
		return fmt.Errorf("retiring kinds %s no longer provides: %w", provider, err)
	}
	return nil
}

// checkKindsFree is seedKinds' ownership refusal without the write, for kinds
// that are only being staged.
func checkKindsFree(ctx context.Context, tx pgx.Tx, orgID, provider string, kinds []KindDef) error {
	names := make([]string, len(kinds))
	for i, k := range kinds {
		names[i] = k.Kind
	}
	var taken string
	err := tx.QueryRow(ctx, `
		select kind from session_kinds
		where kind = any($1::text[])
		  and not (provider = $2 and org_id is not distinct from $3)
		limit 1`, names, provider, orgID).Scan(&taken)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return fmt.Errorf("checking the kinds %s declares: %w", provider, err)
	}
	return fmt.Errorf("%w: %s", ErrKindTaken, taken)
}

// ErrKindTaken is returned when a plugin declares a session kind whose name
// already belongs to somebody else — another org's install, or the core.
var ErrKindTaken = fmt.Errorf("that session kind name is already taken on this instance")

// ProvidedKinds reads the kinds one install provides. Provision is the
// provider column, matched with the org so that two orgs running plugins of
// the same name provide their own kinds and not each other's.
func (s *Store) ProvidedKinds(ctx context.Context, installID string) ([]KindDef, error) {
	rows, err := s.Pool.Query(ctx, `
		select k.kind, k.display, k.actions
		from plugin_installs p
		join session_kinds k on k.provider = p.name and k.org_id = p.org_id
		where p.id = $1 and k.retired_at is null
		order by k.kind`, installID)
	if err != nil {
		return nil, fmt.Errorf("reading the kinds %s provides: %w", installID, err)
	}
	defer rows.Close()
	out := []KindDef{}
	for rows.Next() {
		var def KindDef
		var actions []byte
		if err := rows.Scan(&def.Kind, &def.Display, &actions); err != nil {
			return nil, fmt.Errorf("reading a kind %s provides: %w", installID, err)
		}
		if err := json.Unmarshal(actions, &def.Actions); err != nil {
			return nil, fmt.Errorf("reading the actions of %q: %w", def.Kind, err)
		}
		out = append(out, def)
	}
	return out, rows.Err()
}

// ProvidesKind reports whether this install is the one that provides a kind.
// It is the ownership half of the session surface's boundary: the org check
// says the room is in the install's org, and this says the room is running the
// install's own ceremony. A core kind is provider 'core' with a NULL org and so
// matches no install at all, which is the answer that matters — a plugin must
// never be able to reach into a poker room.
//
// The retirement and the enabled flag are part of the answer, exactly as they
// are in ProvidedKinds above and in Sessions.OfferableKinds. A switched-off
// install provides nothing and a retired kind is nobody's ceremony any more.
// Saying otherwise here would leave the ownership boundary leaning on a guard
// that lives two layers up in hostfn.go instead of on the one sentence this
// function exists to answer.
func (s *Store) ProvidesKind(ctx context.Context, installID, kind string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `
		select exists (
			select 1 from plugin_installs p
			join session_kinds k on k.provider = p.name and k.org_id = p.org_id
			where p.id = $1 and k.kind = $2 and k.retired_at is null and p.enabled)`, installID, kind).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("checking whether %s provides the kind %q: %w", installID, kind, err)
	}
	return ok, nil
}

// ReconcileKinds makes the live registry match the database: every
// non-retired kind of every enabled install, across every org, and nothing
// else. It is the only writer of plugin kinds, so every replica reaches the
// same set from the same rows whatever notification it did or did not see.
// Serialized, so two reconciles cannot publish their reads out of order.
func (h *Host) ReconcileKinds(ctx context.Context) error {
	if h.Kinds == nil {
		return nil
	}
	h.reconcileMu.Lock()
	defer h.reconcileMu.Unlock()
	defer h.reconciles.Add(1)
	rows, err := h.Store.Pool.Query(ctx, `
		select p.id, p.org_id::text, p.name from plugin_installs p
		where p.enabled and exists (
			select 1 from session_kinds k
			where k.provider = p.name and k.org_id = p.org_id and k.retired_at is null)`)
	if err != nil {
		return fmt.Errorf("listing the enabled installs: %w", err)
	}
	type install struct{ id, orgID, name string }
	installs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (install, error) {
		var in install
		return in, r.Scan(&in.id, &in.orgID, &in.name)
	})
	if err != nil {
		return fmt.Errorf("reading an enabled install id: %w", err)
	}
	// An install that cannot be read keeps exactly the kinds it already has
	// here and is reported: a transient error must neither drop a healthy
	// ceremony nor freeze every other org's set. Only a successful read adds
	// or removes. The next change retries it.
	current := h.Kinds.PluginKinds()
	var desired []session.Kind
	var errs []error
	for _, in := range installs {
		id := in.id
		state, err := h.Store.State(ctx, id)
		var defs []KindDef
		if err == nil {
			defs, err = h.Store.ProvidedKinds(ctx, id)
		}
		if err != nil {
			errs = append(errs, err)
			for _, k := range current {
				if k.OrgID == in.orgID && k.Plugin != nil && k.Plugin.Name == in.name {
					desired = append(desired, k)
				}
			}
			continue
		}
		for _, def := range defs {
			desired = append(desired, h.PluginKind(state, def))
		}
	}
	return errors.Join(append(errs, h.Kinds.Sync(desired))...)
}

// Reconciles counts finished ReconcileKinds runs, successful or not. It exists
// so a test can wait for a reconcile to have happened rather than guess.
func (h *Host) Reconciles() int64 { return h.reconciles.Load() }

// PluginKind builds the live kind for one declared ceremony. State and
// actions are contained calls into the guest; CSV is rendered from the
// envelope those calls already projected, so it cannot see more than they
// could.
func (h *Host) PluginKind(st State, def KindDef) session.Kind {
	in := st.Install
	installID := in.ID
	k := session.Kind{
		Name:   def.Kind,
		OrgID:  in.OrgID,
		Plugin: pluginUI(st, ""),
		LivePlugin: func(ctx context.Context, sessionID string) (*session.PluginUI, error) {
			live, err := h.Store.State(ctx, installID)
			if err != nil {
				return nil, err
			}
			return pluginUI(live, sessionID), nil
		},
		// A plugin's config document is whatever the plugin makes of it. The
		// core has no struct to decode it into and inventing one would only
		// describe the plugins that exist today, so it is kept as JSON and
		// passed through — the size cap on the request body is what bounds it.
		NewConfig: func() any { return new(json.RawMessage) },
		State: func(ctx context.Context, _ *pgxpool.Pool, sess store.Session) (any, error) {
			return h.kindState(ctx, in.ID, def.Kind, sess)
		},
		// The envelope State is already the guest's client-safe projection.
		CSV: func(ctx context.Context, env session.Envelope) ([][]string, error) {
			return h.exportCSV(ctx, installID, env)
		},
		Actions: map[string]session.Action{},
	}
	for _, a := range def.Actions {
		action := a
		k.Actions[action.Name] = session.Action{
			Verb:            action.Verb,
			FacilitatorOnly: action.FacilitatorOnly,
			Do: func(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
				h.runAction(w, r, in.ID, def.Kind, action.Name, ac)
			},
		}
	}
	return k
}

// kindState builds the room's ordinary projection without history. A guest
// holding the history grant can build a second projection for space members.
func (h *Host) kindState(ctx context.Context, installID, kind string, sess store.Session) (any, error) {
	input := map[string]any{
		"session":  sess.ID,
		"kind":     kind,
		"phase":    sess.Phase,
		"config":   json.RawMessage(sess.Config),
		"spaceKey": spaceKey(installID, sess.SpaceID),
	}
	in, err := json.Marshal(input)
	if err != nil {
		return nil, err
	}
	// Both calls are on the room's state path, where fetch is forbidden.
	out, err := h.Call(ctx, installID, ExportSessionState, in, ModeSync)
	if err != nil {
		return nil, fmt.Errorf("building the state of session %s: %w", sess.ID, err)
	}
	if len(out) == 0 {
		out = []byte("{}")
	}
	if !json.Valid(out) {
		return nil, fmt.Errorf("the plugin's state for session %s is not JSON", sess.ID)
	}
	public := json.RawMessage(out)

	history, err := h.roomHistory(ctx, installID, sess)
	if err != nil {
		return nil, err
	}
	if history == nil {
		return public, nil
	}
	input["spaceHistory"] = history
	in, err = json.Marshal(input)
	if err != nil {
		return nil, err
	}
	historyReply, err := h.Call(ctx, installID, ExportSessionState, in, ModeSync)
	if err == nil {
		if member := memberStateFromHistory(historyReply); member != nil {
			return spaceMemberState{Public: public, Member: member}, nil
		}
	}
	// Any other reply may contain history. Drop it entirely and keep the
	// independently built board available to both audiences.
	if h.Log != nil {
		h.Log.Warn("plugin room history did not provide a member projection", "install_id", installID, "session_id", sess.ID)
	}
	return public, nil
}

// runAction hands one action to the guest. The dispatcher has already run the
// whole authorization ladder — unknown name, wrong verb, facilitator-only,
// ended session — so by the time this runs, the caller is allowed to be here.
func (h *Host) runAction(w http.ResponseWriter, r *http.Request, installID, kind, action string, ac session.ActionCtx) {
	body, err := readActionBody(r)
	if err != nil {
		http.Error(w, `{"error":"invalid JSON body"}`, http.StatusBadRequest)
		return
	}
	input := map[string]any{
		"session":  ac.Session.ID,
		"kind":     kind,
		"action":   action,
		"user":     ac.UserID,
		"body":     body,
		"spaceKey": spaceKey(installID, ac.Session.SpaceID),
	}
	// Only the principal authorized for the space can act on history. In
	// particular, the action body cannot claim space membership.
	if p, ok := principal.From(r.Context()); ok && !p.IsLinkGuest() {
		history, err := h.roomHistory(r.Context(), installID, ac.Session)
		if err != nil {
			http.Error(w, `{"error":"could not read session history"}`, http.StatusInternalServerError)
			return
		}
		if history != nil {
			input["spaceHistory"] = history
		}
	}
	in, err := json.Marshal(input)
	if err != nil {
		http.Error(w, `{"error":"could not run that action"}`, http.StatusInternalServerError)
		return
	}
	out, err := h.callAction(r.Context(), installID, ac.Session.ID, in)
	switch {
	case err == nil:
	case errors.Is(err, errRoomBusy):
		http.Error(w, `{"error":"the room is busy with another action, try again"}`, http.StatusConflict)
		return
	case errors.Is(err, ErrTooBusy):
		// Not a conflict with the room: the host has no free call for this
		// plugin right now, and the same request may succeed a moment later.
		http.Error(w, `{"error":"the plugin is at capacity, try again"}`, http.StatusServiceUnavailable)
		return
	case errors.Is(err, errRoomLock):
		if h.Log != nil {
			h.Log.Warn("could not take a room's action lock", "install_id", installID, "kind", kind, "error", err)
		}
		http.Error(w, `{"error":"could not run that action"}`, http.StatusServiceUnavailable)
		return
	default:
		if h.Log != nil {
			h.Log.Warn("a plugin action failed", "install_id", installID, "kind", kind, "action", action, "error", err)
		}
		http.Error(w, `{"error":"the plugin could not run that action"}`, http.StatusBadGateway)
		return
	}
	if code, _ := actionRefusal(out); code != "" {
		if h.Log != nil {
			h.Log.Debug("a plugin refused an action", "install_id", installID, "kind", kind, "action", action, "refused", code)
		}
		refusal := actionRefusals[code]
		http.Error(w, refusal.body, refusal.status)
		return
	}
	ac.Broadcast(r.Context(), ac.Session.ID)
	w.WriteHeader(http.StatusNoContent)
}

// actionRefusals is every way a guest may decline an action, and what the
// caller is told for each. The sentences are the host's: a guest picks a code
// and never supplies text, so nothing it writes reaches the response.
var actionRefusals = map[string]struct {
	status int
	body   string
}{
	"invalid":   {http.StatusBadRequest, `{"error":"the plugin refused that action as invalid"}`},
	"forbidden": {http.StatusForbidden, `{"error":"the plugin does not allow you to do that"}`},
	"not-found": {http.StatusNotFound, `{"error":"the plugin could not find what that action names"}`},
	"conflict":  {http.StatusConflict, `{"error":"the plugin refused that action as the room stands"}`},
}

// ErrBadRefusal is an action reply that claims to be a refusal and is not one
// the host knows. It is a fault, charged like a trap, so a guest cannot use
// the refusal channel to report anything but the four codes.
var ErrBadRefusal = errors.New("the plugin's refusal is not one of the known codes")

// actionRefusal reads the code out of an action's output. Only a JSON object
// with a "refused" key, spelled exactly so, is a refusal; everything else is
// an accepted action, because what a guest printed there was ignored before
// refusals existed and a guest built then must keep working.
func actionRefusal(out []byte) (string, error) {
	// A map, not a struct: struct tags match keys case-insensitively.
	var reply map[string]json.RawMessage
	if json.Unmarshal(out, &reply) != nil {
		return "", nil
	}
	refused, ok := reply["refused"]
	if !ok {
		return "", nil
	}
	var code string
	if err := json.Unmarshal(refused, &code); err != nil || actionRefusals[code].status == 0 {
		return "", fmt.Errorf("%w: %.64q", ErrBadRefusal, refused)
	}
	return code, nil
}

// actionLockClass is the first key of the two-key advisory lock a room's
// actions run under. The migration and boot-pin locks use the single-key
// form, which Postgres keeps in a separate key space, so this can never
// block on either (AGENTS.md gotcha 3).
const actionLockClass int32 = 0x70616374

// lockReserve leaves connections available for work that uses the pool while
// holding an advisory lock, such as a guest's key-value calls.
const lockReserve = 2

var (
	errRoomBusy = errors.New("the room is busy with another action")
	errRoomLock = errors.New("could not lock the room for an action")
)

// roomQueue is one room's line on this replica.
type roomQueue struct {
	turn    chan struct{}
	waiters int // guarded by Host.mu
}

// callAction runs one action with the room to itself, on every replica. An
// action is read, change, write inside the guest and the store's write is
// last-wins, so two that overlap lose one of the changes.
//
// It is three waits under one deadline. A room's actions first line up in
// this process, in arrival order and holding nothing, so one room never has
// more than one call in flight or one connection parked here however many
// requests it is sent. The one at the head then waits for an in-flight slot,
// still holding nothing, and only with that takes the Postgres advisory lock
// that keeps the other replicas out. Rooms share no line: a busy one cannot
// hold a quiet one back, only use the in-flight slots every plugin call
// answers to.
//
// A caller that runs out of the deadline is told the room is busy, or the
// plugin at capacity, rather than left hanging.
func (h *Host) callAction(ctx context.Context, installID, sessionID string, in []byte) ([]byte, error) {
	by := time.Now().Add(2 * h.cfg.CallTimeout)
	wait, cancel := context.WithDeadline(ctx, by)
	leave, err := h.enterRoom(wait, sessionID)
	cancel()
	if err != nil {
		return nil, err
	}
	defer leave()
	info := &callInfo{installID: installID, mode: ModeSync, room: sessionID, lockBy: by}
	return h.call(ctx, installID, ExportSessionAction, in, ModeSync, info)
}

// enterRoom waits for the room's turn in this process. The returned func
// gives the turn up and must be called exactly once.
func (h *Host) enterRoom(ctx context.Context, sessionID string) (func(), error) {
	h.mu.Lock()
	q := h.rooms[sessionID]
	if q == nil {
		q = &roomQueue{turn: make(chan struct{}, 1)}
		h.rooms[sessionID] = q
	}
	q.waiters++
	h.mu.Unlock()
	forget := func() {
		h.mu.Lock()
		if q.waiters--; q.waiters == 0 {
			delete(h.rooms, sessionID)
		}
		h.mu.Unlock()
	}
	select {
	case q.turn <- struct{}{}:
		return func() { <-q.turn; forget() }, nil
	case <-ctx.Done():
		forget()
		return nil, errRoomBusy
	}
}

// TryReserveLockConnection accounts for an advisory-lock transaction on the
// host's pool. It returns nil at capacity. Call the release once the transaction
// ends or fails to begin.
func (h *Host) TryReserveLockConnection() func() {
	pool := h.Store.Pool
	if h.roomLocks.Add(1) > max(1, pool.Config().MaxConns-lockReserve) {
		h.roomLocks.Add(-1)
		return nil
	}
	return func() { h.roomLocks.Add(-1) }
}

// lockRoom takes the room's advisory lock, which is what holds the other
// replicas out. The returned func releases it and must be called exactly
// once. Two hash-colliding rooms share a lock, which costs them a wait and
// nothing else.
func (h *Host) lockRoom(ctx context.Context, sessionID string, by time.Time) (func(), error) {
	release := h.TryReserveLockConnection()
	if release == nil {
		return nil, ErrTooBusy
	}
	ctx, cancel := context.WithDeadline(ctx, by)
	defer cancel()
	tx, err := h.Store.Pool.Begin(ctx)
	if err == nil {
		if _, err = tx.Exec(ctx, `select pg_advisory_xact_lock($1, hashtext($2))`, actionLockClass, sessionID); err != nil {
			endRoomLock(tx)
		}
	}
	if err != nil {
		release()
		if ctx.Err() != nil {
			return nil, errRoomBusy
		}
		return nil, fmt.Errorf("%w: session %s: %w", errRoomLock, sessionID, err)
	}
	return func() {
		endRoomLock(tx)
		release()
	}, nil
}

// endRoomLock ends the lock's transaction, which is what releases the lock.
// It is bounded, and if it fails the connection is dead and the server
// dropped the lock with it.
func endRoomLock(tx pgx.Tx) {
	end, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = tx.Rollback(end)
}

// readActionBody reads the request body a plugin action was called with. An
// empty body is an empty document rather than an error: an action that takes
// no arguments is a POST with nothing in it.
func readActionBody(r *http.Request) (json.RawMessage, error) {
	raw, err := io.ReadAll(http.MaxBytesReader(nil, r.Body, maxActionBody))
	if err != nil {
		return nil, err
	}
	if len(raw) == 0 {
		return json.RawMessage("{}"), nil
	}
	if !json.Valid(raw) {
		return nil, fmt.Errorf("the action body is not JSON")
	}
	return json.RawMessage(raw), nil
}

// pluginUI is the install projection the room iframe redacts against, for
// one room. A session:read grant scoped to another session is left off, so
// the browser builds this room no view at all; "" (no room) keeps only an
// unscoped grant.
func pluginUI(st State, sessionID string) *session.PluginUI {
	grants := grantCapabilities(st.Grants)
	if !st.Allows(CapabilitySessionRead, sessionID) {
		grants = slices.DeleteFunc(grants, func(c string) bool { return c == CapabilitySessionRead })
	}
	var pin string
	if st.Install.Bundle != nil {
		pin = st.Install.Bundle.String()
	}
	return &session.PluginUI{
		Bundle:  pin,
		Name:    st.Install.Name,
		Version: st.Install.Version,
		Grants:  grants,
	}
}

// grantCapabilities is the grant list the room iframe redacts against: each
// capability once, sorted, scopes dropped. The host still re-checks on every
// call; this is only so the browser can redact *more*.
func grantCapabilities(grants []Grant) []string {
	seen := map[string]bool{}
	out := []string{}
	for _, g := range grants {
		if seen[g.Capability] {
			continue
		}
		seen[g.Capability] = true
		out = append(out, g.Capability)
	}
	sort.Strings(out)
	return out
}

// maxActionBody bounds what a room can hand a plugin in one action. It matches
// the core's own JSON body cap: a plugin is not a reason to raise it.
const maxActionBody = 1 << 20

// spaceKey is the opaque per-install name of a room's space, handed to the
// guest as "spaceKey" so a plugin can keep data per space without learning
// which space, slug or org it is. It is keyed by the install id, which no
// guest input carries: stable across restarts and replicas, different for
// every install, and never reversible to the space id.
// The install id is the HMAC key, so whoever can read both an
// install id and a space id (an operator) can recompute it; a stored
// per-install secret would close that if it ever matters.
func spaceKey(installID, spaceID string) string {
	mac := hmac.New(sha256.New, []byte(installID))
	mac.Write([]byte("parley-space-key-v1|" + spaceID))
	return hex.EncodeToString(mac.Sum(nil))
}
