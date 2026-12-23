package api

import (
	"context"
	"log/slog"
	"net/http"
	"strings"

	"github.com/lets-parley/parley/internal/api/custody"
)

// pluginRouteHeader is how the browser names the plugin panel an action came
// from. It is not a credential and grants nothing: the request carries the
// user's own cookie and is authorized as that user whatever this says. It
// exists so a host-mediated action is attributable to the surface that
// proposed it.
const pluginRouteHeader = "X-Parley-Plugin-Route"

// statusRecorder remembers what a handler answered, so the audit records only
// the actions that actually happened.
type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (w *statusRecorder) WriteHeader(code int) {
	w.status = code
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusRecorder) Write(b []byte) (int, error) {
	if w.status == 0 {
		w.status = http.StatusOK
	}
	return w.ResponseWriter.Write(b)
}

// pluginRouteAudit records an action a plugin panel proposed and the user's
// own session then performed.
//
// The name is checked against the installs table before it is written. A user
// can put any string in a request header, and an unchecked one would let a
// visitor write arbitrary text into the org's audit log — the record has to
// name a plugin that exists on this instance or it names nothing.
//
// Reads are never audited: a GET changes nothing, and a record per poll would
// bury the writes it exists to show.
//
// Before any of that, an action a plugin proposed is refused unless the room
// runs a ceremony that install provides: the consent screen promises a plugin
// cannot touch a poker or standup room, or another plugin's. The header is
// the only thing that tells a frame's action apart from the user's own, so
// the check keys on it; dropping the header is not a way past it, because the
// frame never holds the request.
func (a *app) pluginRouteAudit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		plugin := r.Header.Get(pluginRouteHeader)
		if plugin == "" {
			next.ServeHTTP(w, r)
			return
		}
		provides, err := a.pluginProvidesKind(r.Context(), plugin, sessionFrom(r.Context()).Kind)
		if err != nil {
			slog.Error("could not check the plugin named on an action", "plugin", plugin, "error", err)
			http.Error(w, `{"error":"internal error"}`, http.StatusInternalServerError)
			return
		}
		if !ownsKind(provides) {
			http.Error(w, `{"error":"a plugin may act only in its own rooms"}`, http.StatusForbidden)
			return
		}
		if r.Method == http.MethodGet || r.Method == http.MethodHead {
			next.ServeHTTP(w, r)
			return
		}
		rec := &statusRecorder{ResponseWriter: w}
		next.ServeHTTP(rec, r)
		if rec.status < 200 || rec.status >= 300 {
			// A refused action is not an action. The server's own answer is
			// what decides, not what the plugin asked for.
			return
		}
		a.recordPluginAction(r, plugin)
	})
}

func (a *app) recordPluginAction(r *http.Request, plugin string) {
	// The response is already written, so this outlives the request context
	// deliberately: a client that hangs up must not lose the record of a
	// change the server has already made.
	ctx := context.WithoutCancel(r.Context())
	// The org is the room's, never the instance's default. This middleware
	// runs inside /sessions/{id}, so the session is already resolved and is
	// the only correct answer: defaulting it would file one tenant's action in
	// another tenant's log, and would ask "is this plugin installed?" of the
	// wrong org.
	org, err := a.orgs.BySpaceID(ctx, sessionFrom(ctx).SpaceID)
	if err != nil {
		slog.Error("could not resolve the org for a plugin action", "error", err)
		return
	}
	p, _ := PrincipalFrom(ctx)
	scope := custody.Scope{OrgID: org.ID, OrgSlug: org.Slug, ActorID: p.UserID}
	// The session id stays out: org admins read this log, and custody is
	// management without access (AGENTS.md gotcha 26).
	// Cut structurally, not by matching the stored id: the URL may spell the
	// uuid in another case.
	action := r.URL.Path
	if rest, ok := strings.CutPrefix(action, "/api/sessions/"); ok {
		_, after, _ := strings.Cut(rest, "/")
		action = "/" + after
	}
	if err := custody.RecordPluginAction(ctx, a.pool, scope, plugin, r.Method+" "+action); err != nil {
		slog.Error("could not record a plugin action", "plugin", plugin, "error", err)
	}
}

// pluginProvidesKind asks whether the named install provides the room's kind.
// A kind name is unique across the instance and its row carries the org of
// the install that provides it, so the join on org is the tenant boundary: a
// same-named plugin in another org provides nothing here. A core kind is
// provider 'core' with no org, and so is provided by no install at all.
func (a *app) pluginProvidesKind(ctx context.Context, name, kind string) (bool, error) {
	var ok bool
	err := a.pool.QueryRow(ctx, `
		select exists (
			select 1 from session_kinds k
			join plugin_installs p on p.name = k.provider and p.org_id = k.org_id
			where k.provider = $1 and k.kind = $2 and k.retired_at is null and p.enabled)`,
		name, kind).Scan(&ok)
	return ok, err
}
