package api

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/api/custody"
	"github.com/lets-parley/parley/internal/auth"
	"github.com/lets-parley/parley/internal/board"
	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/hub"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/poker"
	"github.com/lets-parley/parley/internal/poker/publication"
	"github.com/lets-parley/parley/internal/retro"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/standup"
	"github.com/lets-parley/parley/internal/store"
	"github.com/lets-parley/parley/web"
)

type app struct {
	// casts orders each room's broadcasts; see broadcastLocal.
	casts           roomCasts
	deliveryCtx     context.Context
	deliveryRetries [roomDeliveryPaths]roomRetries
	pool            *pgxpool.Pool
	users           *store.Users
	spaces          *store.Spaces
	sessions        *store.Sessions
	schedules       *standup.Schedules
	// webhooks is nil unless PLUGIN_SECRET_KEY is set: a signing secret
	// that cannot be stored encrypted is not stored at all.
	publications *publication.Connections
	webhooks     *standup.Webhooks
	webhookHosts []string
	ics          *standup.Feeds
	away         *standup.AwayStore
	// now is the clock the calendar feed stamps. Tests freeze it; the process
	// uses time.Now.
	now      func() time.Time
	decks    *store.Decks
	kudos    *store.Kudos
	links    *store.Links
	presence *store.Presence
	hub      *hub.Hub
	// kinds is the session-kind registry, built once at wiring time.
	kinds *session.Registry

	secureCookies bool
	allowedOrigin string
	// sessionIdleTTL and sessionMaxTTL are the session lifetimes this instance
	// enforces; the cookie's Max-Age is the shorter of the two.
	sessionIdleTTL time.Duration
	sessionMaxTTL  time.Duration
	// authMode is ModeOpen or ModeOIDC; oidc is non-nil only in the latter.
	authMode string
	version  string
	oidc     *auth.Provider
	// passcodeAttempts throttles room-code guessing at the join door.
	passcodeAttempts *attemptLimiter
	// lookupAttempts throttles the join-code lookup on its own, smaller budget.
	lookupAttempts    *attemptLimiter
	joinCodeLookupOff bool
	// emotes spaces out seat emotes; per pod, see emoteLimiter.
	emotes emoteLimiter
	limits Limits
	// instanceID names this replica so it can ignore the echo of its own
	// notifications; listenerUp is what /readyz reads to decide whether this
	// replica can still hear the others.
	instanceID string
	listenerUp atomic.Bool
	// orgs resolves the org a slug belongs to. Until an instance is divided,
	// that is always the default org, cached behind defaultOrg.
	orgs *store.Orgs
	// bundles is Options.PluginBundles, or a directory-only store for a bare
	// PluginDir; nil means no plugin UI is served.
	bundles *plugin.BundleStore
	// bootstrapAdmin is the (issuer, subject) pair an operator granted admin
	// of the default org from configuration.
	bootstrapAdmin BootstrapAdmin
	// maxOrgsPerUser is Options.MaxOrgsPerUser, or its default.
	maxOrgsPerUser int
	orgMu          sync.Mutex
	defaultOrg     store.Org
	// custody is the org admin's surface over the org's spaces. It lives in
	// its own package so that "an org admin can manage a space without
	// reading anything said in it" is a link-time fact rather than a promise:
	// nothing in internal/api/custody imports the session, presence or store
	// packages, so a handler there has no type to reach session content
	// through.
	custody *custody.Handlers
	// plugins and pluginHost are the operator's plugin administration surface.
	// main wires both on every boot. Either is nil only where a caller built
	// Options without them, and the screen then reports that no host is
	// running rather than pretending to know a health it cannot observe.
	plugins    *plugin.Store
	pluginHost *plugin.Host
	// pluginReconcile wakes the one goroutine that re-reads the plugin kinds
	// after another replica changed them. Buffered by one, so any number of
	// notifications arriving during a reconcile coalesce into one more.
	pluginReconcile chan struct{}
	metrics         *metrics
	// embedProviders are the meeting clients enabled on this instance; empty
	// means every embed route is 404 and no bearer token is ever read.
	embedProviders []EmbedProvider
	embedHandoffs  *store.EmbedHandoffs
	// jira is nil unless the Jira connection is enabled; see Options.JiraOAuth.
	jira           *jira.Store
	jiraWriteSlots chan struct{}
}

type Options struct {
	SecureCookies bool
	AllowedOrigin string
	// PublicURL is the instance's absolute address, set only when the
	// operator configured BASE_URL. It becomes the app shell's og:url and
	// canonical link; empty omits both.
	PublicURL string
	// AuthMode is ModeOpen (the default) or ModeOIDC.
	AuthMode string
	// OIDC must be set when AuthMode is ModeOIDC and is ignored otherwise.
	OIDC *auth.Provider
	// BootstrapAdmin, when set, is granted admin of the default org the first
	// time that identity signs in. Ignored outside ModeOIDC.
	BootstrapAdmin BootstrapAdmin
	// MaxOrgsPerUser caps the orgs one user other than the instance operator
	// may create (PARLEY_MAX_ORGS_PER_USER). Zero means DefaultMaxOrgsPerUser.
	MaxOrgsPerUser int
	// Version is the build's version string; "dev" when left unset.
	Version string
	// TrustProxyHeaders reads X-Forwarded-For only from hops in
	// TrustedProxyCIDRs. Other forwarding headers are always ignored.
	TrustProxyHeaders bool
	TrustedProxyCIDRs []netip.Prefix
	Limits            Limits
	// SessionIdleTTL and SessionMaxTTL are the session lifetimes, from
	// SESSION_IDLE_TTL and SESSION_MAX_TTL. Zero means the store's default.
	SessionIdleTTL time.Duration
	SessionMaxTTL  time.Duration
	// PluginDir is where loose plugin bundle files live.
	PluginDir string
	// PluginBundles is where plugin UI and slots are read from: a stored
	// bundle first, then PluginDir. Nil with an empty PluginDir means no
	// plugin UI is served; nil with a PluginDir reads the directory alone.
	PluginBundles *plugin.BundleStore

	// Plugins is the durable side of the plugin host, and PluginHost the
	// running one. Both are optional; without Plugins the administration
	// routes answer 503 rather than 404, so an operator is told plugins are
	// off rather than that the page does not exist.
	Plugins    *plugin.Store
	PluginHost *plugin.Host

	// MetricsEnabled mounts an unauthenticated Prometheus exposition at
	// /metrics. Off by default: the route does not exist unless this is set.
	MetricsEnabled bool
	// DisableJoinCodeLookup turns POST /api/join-codes/lookup into a 404 for
	// every code (JOIN_CODE_LOOKUP=false). Invite links keep working.
	DisableJoinCodeLookup bool
	// WhiteboardEnabled offers the whiteboard kind (WHITEBOARD_ENABLED). Off,
	// existing boards can be read but not changed, and no new one is made.
	WhiteboardEnabled bool
	// EmbedProviders are the meeting clients Parley may run inside
	// (EMBED_PROVIDERS). Empty turns the embedded session off entirely.
	EmbedProviders []EmbedProvider
	// JiraOAuth is the operator's Atlassian app (JIRA_OAUTH_CLIENT_ID and
	// JIRA_OAUTH_CLIENT_SECRET). The Jira routes answer 404 unless it is set
	// and AuthMode is ModeOIDC, and 503 while PLUGIN_SECRET_KEY is missing.
	JiraOAuth jira.Config

	// Context bounds the cross-replica notification listener. Leave it nil
	// outside of tests: the listener then lives as long as the process.
	Context context.Context

	// StandupScheduleInterval is how often this replica checks for a
	// scheduled async standup slot to open. Zero runs no scheduler.
	StandupScheduleInterval time.Duration

	// StandupWebhookHosts is STANDUP_WEBHOOK_HOSTS: the destination hosts a
	// space owner's standup webhook may name. Empty allows none. Delivery
	// runs on the StandupScheduleInterval ticker.
	StandupWebhookHosts []string

	// Now is the clock the calendar feed stamps and windows against. Nil means
	// time.Now. It is not operator configuration; tests freeze it so a feed
	// can be compared to a fixed calendar.
	Now func() time.Time

	sessionRevalidationInterval time.Duration
}

type Limits struct {
	// IdentityIPHourly has to cover a whole team, because an office usually
	// reaches Parley from one address, and so does everyone behind a reverse
	// proxy that Parley does not trust.
	IdentityIPHourly     int
	IdentityGlobalHourly int
	// LinkRedemptionIPHourly is redemption's own per-address budget. It has to
	// be at least store.LinkRedemptionCap, or a team on one egress address
	// cannot reach the cap the link advertises.
	LinkRedemptionIPHourly int
	SpacesPerIdentity      int
	SessionsPerSpace       int
	DecksPerSpace          int
	KudosPerSpace          int
	StoriesPerSession      int
	LinksPerSession        int
	// WSMaxPerToken bounds the live WebSockets one session token may hold on
	// one replica. A client with several tabs is ordinary; a client with a
	// hundred sockets is spending goroutines, send buffers and a revalidation
	// query every 30s that nobody asked for.
	WSMaxPerToken int
}

func (l Limits) withDefaults() Limits {
	if l.IdentityIPHourly == 0 {
		l.IdentityIPHourly = 50
	}
	if l.IdentityGlobalHourly == 0 {
		l.IdentityGlobalHourly = 500
	}
	if l.LinkRedemptionIPHourly == 0 {
		l.LinkRedemptionIPHourly = 50
	}
	if l.SpacesPerIdentity == 0 {
		l.SpacesPerIdentity = 50
	}
	if l.SessionsPerSpace == 0 {
		l.SessionsPerSpace = 500
	}
	if l.DecksPerSpace == 0 {
		l.DecksPerSpace = 20
	}
	if l.KudosPerSpace == 0 {
		l.KudosPerSpace = 500
	}
	if l.StoriesPerSession == 0 {
		l.StoriesPerSession = 500
	}
	if l.LinksPerSession == 0 {
		l.LinksPerSession = 20
	}
	if l.WSMaxPerToken == 0 {
		l.WSMaxPerToken = 8
	}
	return l
}

// Handler owns both the HTTP router and the lifecycle of its WebSocket hub.
type Handler struct {
	http.Handler
	hub *hub.Hub
	// stopBackground cancels the goroutines Router started that reach the
	// database, and background is how Shutdown waits for them: the caller
	// closes the pool the moment Shutdown returns.
	stopBackground context.CancelFunc
	background     *sync.WaitGroup
}

func (h *Handler) Shutdown() {
	h.stopBackground()
	h.background.Wait()
	h.hub.Shutdown()
}

func Router(pool *pgxpool.Pool, opts Options) *Handler {
	// A duplicate kind is a wiring mistake in this very function, so it can
	// only be a programming error — fail the process rather than serve a
	// registry that is missing a kind.
	kinds := session.NewRegistry()
	var boards boardLimiter
	for _, k := range []session.Kind{poker.Kind(), standup.Kind(), retro.Kind(), board.Kind(opts.WhiteboardEnabled, boards.allow)} {
		if err := kinds.Register(k); err != nil {
			panic(fmt.Sprintf("wiring session kinds: %v", err))
		}
	}
	mode := opts.AuthMode
	if mode == "" {
		mode = ModeOpen
	}
	a := &app{
		pool: pool,
		users: &store.Users{
			Pool:    pool,
			IdleTTL: opts.SessionIdleTTL,
			MaxTTL:  opts.SessionMaxTTL,
		},
		orgs:      &store.Orgs{Pool: pool},
		spaces:    &store.Spaces{Pool: pool},
		sessions:  &store.Sessions{Pool: pool},
		schedules: &standup.Schedules{Pool: pool},
		away:      &standup.AwayStore{Pool: pool},
		decks:     &store.Decks{Pool: pool},
		kudos:     &store.Kudos{Pool: pool},
		links:     &store.Links{Pool: pool},
		presence: &store.Presence{
			Pool:      pool,
			ReplicaID: replicaID(),
			// Twice the pong deadline. A client is pinged every 25s and has 50s
			// to answer, so anything shorter would drop people who are merely
			// slow to reply — the opposite of what presence is for.
			Window: 2 * hub.PongDeadline,
		},
		hub:            hub.New(),
		kinds:          kinds,
		secureCookies:  opts.SecureCookies,
		allowedOrigin:  opts.AllowedOrigin,
		sessionIdleTTL: opts.SessionIdleTTL,
		sessionMaxTTL:  opts.SessionMaxTTL,
		authMode:       mode,
		version:        cmp.Or(opts.Version, "dev"),

		passcodeAttempts: newAttemptLimiter(pool),
		lookupAttempts: &attemptLimiter{
			pool: pool, limit: lookupAttemptLimit, window: lookupAttemptWindow, now: time.Now,
		},
		joinCodeLookupOff: opts.DisableJoinCodeLookup,
		limits:            opts.Limits.withDefaults(),
		instanceID:        newInstanceID(),
		plugins:           opts.Plugins,
		pluginHost:        opts.PluginHost,
		now:               opts.Now,
		embedProviders:    opts.EmbedProviders,
	}
	a.bundles = opts.PluginBundles
	if a.bundles == nil && opts.PluginDir != "" {
		a.bundles = &plugin.BundleStore{Dir: opts.PluginDir}
	}
	a.embedHandoffs = &store.EmbedHandoffs{Users: a.users}
	if a.now == nil {
		a.now = time.Now
	}
	if pool != nil {
		a.ics = &standup.Feeds{Pool: pool}
	}
	// Set before anything is served: ReserveToken reads it from the handler
	// goroutine and nothing has a socket yet.
	a.hub.MaxPerToken = a.limits.WSMaxPerToken
	a.custody = &custody.Handlers{
		Store:      &custody.Store{Pool: pool, NewPasscode: func() string { return passcodeSource() }, NewInviteToken: store.NewToken},
		InvitesOff: mode != ModeOIDC,
		// An org revoke drops every space the person held in that org, so the
		// sockets they already have open have to go too — here, and on every
		// other replica, which is what the notification is for. One space at a
		// time, because that is the scope the revoke actually had: the same
		// person may hold spaces in other orgs, and those sockets stay.
		OnMembershipRevoked: func(ctx context.Context, userID string, spaceIDs []string) {
			for _, spaceID := range spaceIDs {
				a.hub.DisconnectSpaceMember(spaceID, userID)
				a.notifyMemberRevoke(ctx, spaceID, userID)
			}
		},
	}
	if mode == ModeOIDC {
		a.oidc = opts.OIDC
		a.bootstrapAdmin = opts.BootstrapAdmin
	}
	a.maxOrgsPerUser = cmp.Or(opts.MaxOrgsPerUser, DefaultMaxOrgsPerUser)
	listenCtx := opts.Context
	if listenCtx == nil {
		listenCtx = context.Background()
	}
	// The plugin host is built before this function is called, because main
	// needs it for the job and outbox workers, so the two halves it needs from
	// here are handed over now: the registry a ceremony plugin registers its
	// kind into, and the live session surface parley_session_get and
	// parley_session_patch answer through. Without these the host functions
	// return ErrNoSessions and an enabled ceremony plugin offers nothing —
	// a feature that is dead unless it is wired, which is why this is here and
	// not in main.
	if opts.PluginHost != nil {
		opts.PluginHost.Kinds = kinds
		opts.PluginHost.Sessions = &pluginSessions{app: a}
		if pool != nil {
			// Every lifecycle write reconciles this replica and tells the
			// others to, so a ceremony is on offer everywhere without a restart.
			opts.PluginHost.OnChange = a.pluginsChanged
			a.pluginReconcile = make(chan struct{}, 1)
			// Whatever was enabled when the process last ran is enabled now:
			// a restart must not silently retire every plugin ceremony on the
			// instance.
			if err := opts.PluginHost.ReconcileKinds(listenCtx); err != nil {
				slog.Error("could not offer the session kinds of the enabled plugins", "error", err)
			}
		}
	}

	bgCtx, stopBackground := context.WithCancel(listenCtx)
	background := &sync.WaitGroup{}
	a.deliveryCtx = bgCtx
	for path := range a.deliveryRetries {
		a.deliveryRetries[path].pending = make(map[string]roomRetry)
	}
	if a.pluginReconcile != nil {
		background.Go(func() { a.runPluginReconcile(bgCtx) })
	}
	if pool != nil && opts.StandupScheduleInterval > 0 {
		background.Go(func() {
			standup.RunScheduler(bgCtx, pool, opts.StandupScheduleInterval, a.limits.SessionsPerSpace, a.broadcastState)
		})
	}
	a.webhookHosts = opts.StandupWebhookHosts
	if opts.JiraOAuth.ClientID != "" && mode == ModeOIDC {
		a.jira = jira.New(pool, opts.Plugins, opts.JiraOAuth, opts.AllowedOrigin+"/auth/jira/callback") // RedirectURL, when set, wins
		if pool != nil {
			// The lock transactions leave connections for Jira OAuth and other traffic.
			a.jiraWriteSlots = make(chan struct{}, max(0, min(2, pool.Config().MaxConns-2)))
		}
	}
	if pool != nil && opts.Plugins != nil && opts.Plugins.Cipher != nil {
		a.publications = &publication.Connections{Pool: pool, Secrets: opts.Plugins}
		a.webhooks = &standup.Webhooks{
			Pool:          pool,
			BaseURL:       opts.AllowedOrigin,
			Seal:          opts.Plugins.SealWebhook,
			Open:          opts.Plugins.OpenWebhook,
			Undecryptable: plugin.ErrSecretUndecryptable,
			Send:          guardedWebhookSend(&plugin.Fetcher{}, opts.StandupWebhookHosts),
		}
		if opts.StandupScheduleInterval > 0 {
			background.Go(func() { a.webhooks.Run(bgCtx, opts.StandupScheduleInterval) })
		}
	}

	a.hub.OnPresenceChange = func(sessionID string) {
		a.broadcastState(context.Background(), sessionID)
	}
	a.hub.OnJoin = func(sessionID, userID string) error {
		// Attach first; pong retries only while this has not yet succeeded.
		if err := a.presence.Join(context.Background(), sessionID, userID); err != nil {
			slog.Error("could not record session participant", "session", sessionID, "user", userID, "error", err)
			return err
		}
		return nil
	}
	a.hub.OnFacilitatorSeen = func(sessionID, userID string) {
		ctx := context.Background()
		a.sessions.TouchFacilitatorSeen(ctx, sessionID, userID)
		// Fires on connect and on every pong, which is exactly the heartbeat
		// presence needs — no second timer required.
		if err := a.presence.Seen(ctx, sessionID, userID); err != nil {
			slog.Error("could not record presence", "session", sessionID, "user", userID, "error", err)
		}
	}
	a.hub.RevalidationInterval = opts.sessionRevalidationInterval
	a.hub.ValidateSession = func(ctx context.Context, tokenID string) (time.Time, error) {
		return a.users.TokenExpiry(ctx, []byte(tokenID))
	}
	// Link-aware, and it needs the room to be: a link guest is deliberately not
	// a member of the room's space, so a check that only knew the space would
	// evict them on the revalidation tick.
	a.hub.ValidateMembership = func(ctx context.Context, sessionID, spaceID, userID string) (bool, error) {
		return a.spaces.IsMemberOrLinkGuest(ctx, spaceID, sessionID, userID)
	}
	a.hub.OnDisconnect = func(sessionID, userID string) {
		if err := a.presence.Gone(context.Background(), sessionID, userID); err != nil {
			slog.Error("could not clear presence", "session", sessionID, "user", userID, "error", err)
		}
	}
	if opts.WhiteboardEnabled {
		a.hub.CursorsOpen = cursorsOpen
		a.hub.AllowCursor = new(cursorLimiter).allow
	}
	if opts.MetricsEnabled {
		a.metrics = newMetrics(pool, a.hub)
		a.passcodeAttempts.onThrottled = a.metrics.incPasscodeThrottled
		a.lookupAttempts.onThrottled = a.metrics.incJoinCodeLookupThrottled
		a.hub.OnTextWrite = a.metrics.observeTextWrite
	}

	// Set up the hub and metrics before background delivery can use them.
	// A nil pool still supports /version without starting database work.
	if pool != nil {
		background.Go(func() { a.listen(bgCtx) })
		background.Go(func() { a.sweepPresence(bgCtx) })
		background.Go(func() { a.runRoomRetries(bgCtx, roomSnapshot) })
		background.Go(func() { a.runRoomRetries(bgCtx, roomNotify) })
	}

	root := chi.NewRouter()
	// Request IDs are accepted from a trusted proxy before RemoteAddr is
	// rewritten, so the peer we check is the socket, not the forwarded client.
	root.Use(acceptTrustedRequestID(opts.TrustedProxyCIDRs))
	root.Use(middleware.RequestID)
	root.Use(echoRequestID)
	// Forwarded addresses affect both open-mode identity creation and room-code
	// throttles, so they are accepted only across an explicitly trusted chain.
	if opts.TrustProxyHeaders {
		root.Use(trustedProxyHeaders(opts.TrustedProxyCIDRs, slog.Default()))
	}
	root.Use(withClientAddr)
	root.Use(middleware.Recoverer)

	// securityHeaders splits into two route-scoped profiles. The plugin UI
	// frame gets its own group, with its own middleware, because the global
	// profile sets X-Frame-Options: DENY and a framed document that carries it
	// is blocked before any CSP is read. Making the carve-out a group rather
	// than a path check inside securityHeaders is the whole point: a group is
	// reachable only by being registered in it, while a path check is a
	// matching rule, and matching rules get evaded.
	// The meeting-client add-on documents are the other framable group.
	spa := web.SPAHandler(opts.PublicURL)
	a.mountEmbedDocuments(root, spa)
	a.mountPluginFrame(root)
	r := root.With(securityHeaders)

	// chi answers a known path with an unknown method from its own
	// method-not-allowed handler, which is not in the route tree and so runs
	// no route group's middleware. Moving securityHeaders off root.Use and
	// onto this group therefore sent every 405 out bare — no CSP, no nosniff,
	// no X-Frame-Options — and a route walk that only exercises registered
	// method+path pairs structurally cannot see it. Registering the handler
	// through `r` is what puts it back behind the same profile: chi wraps an
	// inline mux's handler in that mux's middleware and hangs it on the
	// parent, which is exactly what r.NotFound below already relies on.
	r.MethodNotAllowed(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusMethodNotAllowed)
	})

	// Liveness must never touch the database: a DB blip restarting the process
	// would drop every WebSocket in the room.
	r.Get("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	})

	// Unauthenticated, off by default, and outside /api so it carries none of
	// the session or CSRF middleware. Keep it off any public ingress.
	if a.metrics != nil {
		r.Method(http.MethodGet, "/metrics", a.metrics.handler())
	}

	// Same reasoning, plus one more: "am I running the patched build?" has to be
	// answerable before Postgres is up, so this touches neither the database
	// nor the session.
	r.Get("/version", func(w http.ResponseWriter, _ *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"version": a.version})
	})

	r.Get("/readyz", func(w http.ResponseWriter, req *http.Request) {
		ctx, cancel := context.WithTimeout(req.Context(), 3*time.Second)
		defer cancel()
		if err := pool.Ping(ctx); err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			w.Write([]byte("database unreachable"))
			return
		}
		// A replica that cannot hear the others still answers requests and
		// still holds its WebSockets — it just never learns that anyone else
		// changed anything. Ready has to mean "in the room", not "process
		// alive", or a dead listener stays invisible behind a green probe.
		if !a.listenerHealthy() {
			w.WriteHeader(http.StatusServiceUnavailable)
			w.Write([]byte("not listening for session changes"))
			return
		}
		w.WriteHeader(http.StatusOK)
		w.Write([]byte("ok"))
	})

	// A calendar client fetches this with the token in the path and no cookie.
	// It sits outside /api so it carries neither the JSON-body guard nor the
	// cross-site guard: a GET with no cookie has nothing for either to defend.
	// redactICSPath runs on the matched route, after chi has copied the token
	// out, and is what keeps the secret off every log line.
	r.With(redactICSPath).Get("/ics/{token}", a.handleICSFeed)

	// Sign-in lives outside /api: these are browser navigations that arrive
	// from the identity provider's domain, so the JSON-body and cross-site
	// guards that protect the API would reject them by design. Their own CSRF
	// protection is the state value carried in the sign-in cookie.
	r.Route("/auth", func(r chi.Router) {
		r.Get("/login", a.handleAuthLogin)
		r.Get("/callback", a.handleAuthCallback)
		// The Jira connection's return hop. Its CSRF story is the state in
		// the sealed parley_jira_connect cookie, bound to the signed-in user
		// and the org; the handler resolves and checks the principal itself.
		r.With(a.requireJira, resolvePrincipal(a.users, true, nil)).Get("/jira/callback", a.handleJiraCallback)
	})

	// The top-level half of the embedded-session handoff: an ordinary Parley
	// page, X-Frame-Options DENY like every other, where a signed-in person
	// binds a frame's request by typing the code the frame shows. It is
	// outside /api, so it brings its own CSRF defense: rejectCrossSite here,
	// plus the Lax cookie.
	// Cookies only — a bearer never binds a handoff.
	r.Route("/embed", func(r chi.Router) {
		r.Use(a.requireEmbed)
		r.Use(rejectCrossSite(a.allowedOrigin))
		r.Use(resolvePrincipal(a.users, mode == ModeOIDC, nil))
		r.Get("/signin", a.handleEmbedSigninPage)
		r.Post("/signin", a.handleEmbedSigninBind)
		r.Get("/*", http.NotFound)
		r.Post("/*", http.NotFound)
	})

	r.Route("/api", func(r chi.Router) {
		r.Use(rejectCrossSite(a.allowedOrigin))
		r.Use(requireJSONBody)
		r.Use(limitAPIRequestBody)
		r.Use(resolvePrincipal(a.users, mode == ModeOIDC, a.embedBearer(authorizationBearer)))
		// An embedded session reaches only the allow-list in embed.go; every
		// other /api route answers it 403 here, before any of the gates below.
		// It looks the route up in root because this middleware runs before
		// the subrouters below have matched anything.
		r.Use(gateEmbedded(root))

		r.Get("/auth", a.handleAuthConfig)
		// The frame's half of the embedded-session handoff. Neither route
		// takes a principal: the handoff is proven by the verifier alone.
		r.Route("/embed", func(r chi.Router) {
			r.Use(a.requireEmbed)
			r.Post("/handoff", a.handleEmbedHandoff)
			r.Post("/session", a.handleEmbedSession)
			r.Get("/*", http.NotFound)
			r.Post("/*", http.NotFound)
		})
		// Redeeming is the one door a link guest walks through, so it is the
		// one /api route that neither requires an identity nor rejects a link
		// one. Everything it mints is scoped to a single room.
		r.Post("/links/redeem", a.handleRedeemLink)
		// The same door's window: the room's title for the holder of a live
		// link, before they spend a redemption. Open to the same callers.
		r.Post("/links/preview", a.handlePreviewLink)
		// An org invite link (#1397). The token in the body names the org, so
		// the route carries no org and never calls orgFrom. A link guest is
		// refused at the door and again in SQL; an embedded session by the
		// allow-list.
		r.With(rejectLinkPrincipal, RequireUser).Post("/org-invites/redeem", a.handleRedeemOrgInvite)
		// The landing page's join-code box. Anonymous by purpose, and open to
		// a link guest for the same reason the invite handle it mints is: the
		// code, not the caller, is the capability. Embedded sessions are
		// refused by the allow-list — a side panel never navigates out.
		r.Post("/join-codes/lookup", a.handleJoinCodeLookup)

		// The identity routes sit outside RequireUser — they are where an
		// identity comes from — so link guests are turned away here
		// explicitly. Renaming in particular: a link guest wearing the
		// facilitator's name on the roster is the cheapest impersonation in
		// the product.
		r.With(rejectLinkPrincipal).Post("/me", a.handlePostMe)
		// Open to a link guest: the only identity read that is. It hands
		// back what the guest already has — its own name, avatar and bound
		// room — so a browser with no local storage can recover instead of
		// being stranded in the name gate. Name and settings writes stay
		// shut; the avatar (PATCH /me/avatar below) is the one exception.
		r.Get("/me", a.handleGetMe)
		// Open to a link guest too, and beside the avatar the only write on
		// its identity that is: it spends the credential rather than
		// reshaping it. A guest on a
		// borrowed browser otherwise has no way to stop the cookie outliving
		// the visit. It deletes the caller's own session_tokens row and
		// nothing else — votes, standup entries and CSV attribution survive
		// leaving exactly as they survive revocation.
		r.Delete("/me", a.handleDeleteMe)
		// Its own route, and permitted under both auth modes: choosing an
		// avatar is not choosing a name, so the provider owning names in OIDC
		// mode does not reach it. It answers 401 itself. Open to a link guest:
		// it writes only the caller's own users.avatar_icon, never the name,
		// so it cannot be used to impersonate anyone on the roster. An expired
		// or revoked link resolves as no principal and gets that 401.
		r.Patch("/me/avatar", a.handlePatchMeAvatar)
		r.With(rejectLinkPrincipal).Patch("/me/settings", a.handlePatchMeSettings)
		// The personal calendar feed. The plaintext token is returned once,
		// from the mint, and is not recoverable after that. A link guest has
		// no account to hang a feed on.
		r.With(rejectLinkPrincipal).Get("/me/ics", a.handleGetICS)
		r.With(rejectLinkPrincipal).Post("/me/ics", a.handleMintICS)
		r.With(rejectLinkPrincipal).Delete("/me/ics", a.handleRevokeICS)
		// A person's own away days for async standups. A link guest has no
		// account and is never counted as owing an answer, so it has none.
		r.With(rejectLinkPrincipal).Get("/me/away", a.handleListAway)
		r.With(rejectLinkPrincipal).Post("/me/away", a.handleAddAway)
		r.With(rejectLinkPrincipal).Delete("/me/away/{id}", a.handleDeleteAway)

		r.Group(func(r chi.Router) {
			r.Use(RequireUser)
			// Cross-org and deliberately un-prefixed: both answer "which
			// orgs and spaces does this cookie reach", which is the question
			// the landing page asks before it knows an org to ask within.
			r.Get("/orgs", a.handleListMyOrgs)
			// Any signed-in OIDC user may create an org; only the instance
			// operator may give it a claim value. Open mode is refused before
			// anything reads the store.
			r.With(a.refuseOpenMode).Post("/orgs", a.handleCreateOrg)
			r.Get("/spaces", a.handleListMySpaces)
			r.Post("/spaces", a.handleCreateSpace)
			// The instance plugin catalog. Reading it takes membership of
			// some org, checked in the handler; uploading takes the default
			// org's admins. Its CSRF story is rejectCrossSite plus the upload's
			// non-safelisted Content-Type, which forces a preflight.
			r.Get("/catalog", a.handleCatalog)
			r.With(a.requireInstanceOperator).Post("/catalog/bundles", a.handleUploadBundle)
			r.With(a.requireInstanceOperator).Delete("/catalog/bundles", a.handleRemoveBundle)
			r.With(a.requireInstanceOperator).Get("/catalog/loaded", a.handleLoadedBundles)
		})

		// Everything that resolves a space slug hangs off an org, because a
		// slug is unique inside one org rather than across the instance.
		r.Route("/orgs/{org}", func(r chi.Router) {
			// Open to anonymous callers, and so also outside RequireUser and
			// requireOrgMember: this is the link-landing view someone reads
			// before they have joined anything. A link guest is refused —
			// its capability is one room, never a space around it.
			r.With(rejectLinkPrincipal).Get("/spaces/{slug}", a.handleGetSpace)
			// Anonymous for the same reason and mounted beside it: this is
			// where someone who has not signed in yet trades an invite
			// passcode for a short-lived handle to carry across the provider
			// round trip. It is a passcode attempt, so it spends from the
			// join door's throttle budget under the same key, and it takes
			// the read above's 404 posture so it cannot enumerate spaces. A
			// link guest is refused: its capability is one room, and a handle
			// on the space around it is not something it may mint.
			r.With(rejectLinkPrincipal).Post("/spaces/{slug}/invite", a.handleMintInviteHandle)
			// An invite enrolling its holder into the org (#1395). Outside
			// requireOrgMember because the caller is not a member yet, so the
			// handler never calls orgFrom. A link guest is refused at the
			// door and again in SQL; an embedded session by the allow-list.
			r.With(rejectLinkPrincipal, RequireUser).Post("/spaces/{slug}/enroll", a.handleEnroll)

			// The caller's own Jira connection in this org. Off (404) unless
			// configured; a link guest is refused, and an embedded session is
			// refused by the allow-list.
			r.Route("/jira", func(r chi.Router) {
				r.Use(a.requireJira, rejectLinkPrincipal, RequireUser, a.requireOrgMember)
				r.Post("/connect", a.handleJiraConnect)
				r.Get("/connection", a.handleJiraStatus)
				r.Delete("/connection", a.handleJiraDisconnect)
				r.Put("/connection/site", a.handleJiraSite)
			})

			r.Group(func(r chi.Router) {
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				// The org directory. RequireUser is ahead of
				// requireOrgMember deliberately: a link guest belongs to no
				// org, and it has to be refused 401 here — the same answer
				// GET /api/spaces gives it — rather than 404 one middleware
				// later. If this route ever answered for a link guest, one
				// link to one standup would become a listing of every
				// org-visible space on the instance.
				r.Get("/spaces", a.handleListOrgSpaces)
				r.Get("/plugins/panels", a.handleOrgPluginPanels)
				r.Post("/spaces/{slug}/join", a.handleJoinSpace)
				r.Post("/spaces/{slug}/seen", a.handleMarkSpaceSeen)
				r.With(a.requireSpaceOwner).Post("/spaces/{slug}/passcode", a.handleSetPasscode)
				r.Post("/spaces/{slug}/sessions", a.handleCreateSession)
			})

			// A space's decks. Reading them is gated on membership of the
			// space itself rather than of the org: deck names are things a
			// team wrote, and a private space must not have them enumerable
			// by every org member. Writing is the owner's, alongside the
			// other housekeeping on the space.
			r.Route("/spaces/{slug}/decks", func(r chi.Router) {
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				r.With(a.requireSpaceMember).Get("/", a.handleListDecks)
				r.Group(func(r chi.Router) {
					r.Use(a.requireSpaceOwner)
					r.Post("/", a.handleCreateDeck)
					r.Patch("/{deckId}", a.handleUpdateDeck)
					r.Delete("/{deckId}", a.handleDeleteDeck)
				})
			})

			// A space's kudos. Every verb is the member's: giving thanks
			// is not housekeeping, and the wall is the space's own. A link
			// guest is refused 401 by RequireUser before requireSpaceMember
			// could 404 it — guests neither send nor receive.
			r.Route("/spaces/{slug}/kudos", func(r chi.Router) {
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				r.Use(a.requireSpaceMember)
				r.Get("/", a.handleListKudos)
				r.Post("/", a.handleGiveKudo)
				r.Delete("/{id}", a.handleWithdrawKudo)
				r.Post("/{id}/seen", a.handleSeenKudo)
				r.Put("/{id}/answer", a.handleAnswerKudo)
				r.Delete("/{id}/answer", a.handleUnanswerKudo)
			})

			// Managing the space itself is owner-only, and the middleware
			// answers 404 to anyone outside the space rather than admitting
			// it exists. These hang off the router by method rather than a
			// Route group, because GET /spaces/{slug} is already mounted at
			// this pattern and is deliberately open to non-members.
			r.Group(func(r chi.Router) {
				r.Use(a.requireOrgMember)
				r.Use(a.requireSpaceOwner)
				r.Patch("/spaces/{slug}", a.handleRenameSpace)
				r.Delete("/spaces/{slug}", a.handleDeleteSpace)
				// Who can find this space at all is housekeeping on it, so
				// it sits with renaming and deleting rather than with the
				// member-level controls. A link guest gets 404 here, from
				// requireOrgMember: it belongs to no org.
				r.Patch("/spaces/{slug}/visibility", a.handleSetVisibility)
			})

			// A space's standup schedule. Members may read it; only an owner
			// may change it. A link guest is refused 403 before any lookup.
			r.Route("/spaces/{slug}/standup-schedule", func(r chi.Router) {
				r.Use(rejectLinkPrincipal)
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				r.With(a.requireSpaceMember).Get("/", a.handleGetStandupSchedule)
				r.With(a.requireSpaceOwner).Put("/", a.handlePutStandupSchedule)
			})

			// A space's team participation trend: weekly team ratios only,
			// for its members. A link guest is refused 403 before any lookup.
			r.With(rejectLinkPrincipal, RequireUser, a.requireOrgMember, a.requireSpaceMember).
				Get("/spaces/{slug}/standup-trend", a.handleStandupTrend)

			// A space's standup webhook. Owner-only on every verb: the URL is
			// a capability on the receiving end, and the secret is shown once.
			r.Route("/spaces/{slug}/standup-webhook", func(r chi.Router) {
				r.Use(rejectLinkPrincipal)
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				r.Use(a.requireSpaceOwner)
				r.Get("/", a.handleGetStandupWebhook)
				r.Put("/", a.handlePutStandupWebhook)
				r.Delete("/", a.handleDeleteStandupWebhook)
			})

			// The Jira number field a space's estimates map to. Owner-only:
			// the list is read through the owner's own connection, and
			// nothing is written to Jira. Off (404) unless Jira is
			// configured; a link guest is refused 403 before any lookup.
			r.Route("/spaces/{slug}/jira-estimate-field", func(r chi.Router) {
				r.Use(a.requireJira, rejectLinkPrincipal, RequireUser, a.requireOrgMember, a.requireSpaceOwner)
				r.Get("/", a.handleGetJiraEstimateField)
				r.Put("/", a.handlePutJiraEstimateField)
			})

			// Org custody. An org admin may manage any space in the org,
			// including a private one they are not in, and may read nothing
			// said inside it. The gate is three deep on purpose: RequireUser
			// so a link guest is 401 rather than 404 one step later,
			// requireOrgMember so an outsider is told nothing about whether
			// the org exists, and requireOrgAdmin so an ordinary member is
			// refused. custodyScope then hands the custody package the
			// trust-bearing values — the resolved org and the acting user —
			// which are the ones that must never be attacker-controlled. The
			// handlers do read route params, but only to address a resource
			// (which space, which member) inside the org already fixed here.
			r.Group(func(r chi.Router) {
				r.Use(RequireUser)
				r.Use(a.requireOrgMember)
				r.Use(a.requireOrgAdmin)
				r.Use(a.custodyScope)
				// Purging the org is not an action on a space, so it is
				// mounted at the org itself rather than inside the custody
				// tree. It is irreversible and asks for the org's own slug
				// back before it will run.
				r.Delete("/", a.custody.PurgeOrg)
				r.Route("/admin", a.custody.Mount)
				// Plugin administration sits behind the same gate. It is the
				// consent conversation — the only place a human sees what a
				// plugin is asking for before it gets it — so the 403 for an
				// ordinary member is here, in the middleware, and not in
				// whether the client drew a nav link.
				r.Route("/admin/plugins", a.mountPlugins)
			})

			r.Route("/spaces/{slug}/members/{userId}", func(r chi.Router) {
				r.Use(a.requireOrgMember)
				r.Use(a.requireSpaceOwner)
				r.Post("/role", a.handleSetMemberRole)
				r.Delete("/", a.handleRemoveMember)
			})

			// Renaming and deleting a room are housekeeping on the space, so
			// they are owner-only and live here rather than under
			// /sessions/{id}, where the facilitator-scoped meeting controls
			// are. Closing a room stays the facilitator's: it ends a meeting,
			// it does not discard one.
			r.Route("/spaces/{slug}/sessions/{id}", func(r chi.Router) {
				r.Use(a.requireOrgMember)
				r.Use(a.requireSpaceOwner)
				r.Patch("/", a.handleRenameRoom)
				r.Delete("/", a.handleDeleteRoom)
			})
		})

		// requireSessionMember answers 404 for anonymous callers too, so these
		// routes sit outside RequireUser: a session's existence is never
		// disclosed to anyone outside its space.
		r.Route("/sessions/{id}", func(r chi.Router) {
			r.Use(a.requireSessionMember)
			// A plugin panel proposes; this performs, as the user. The
			// header names the plugin so the change is attributable, and it
			// only ever narrows: a plugin's action outside its own rooms is
			// refused. It grants nothing the gates above did not.
			r.Use(a.pluginRouteAudit)
			r.Get("/", a.handleGetSession)
			r.Group(func(r chi.Router) {
				r.Use(rejectLinkPrincipal)
				r.Use(requireFacilitator)
				r.Get("/publication/connection", a.publicationHandler("connection"))
				r.With(rejectEnded).Post("/publication/connection", a.publicationHandler("connection"))
				r.Delete("/publication/connection", a.publicationHandler("connection"))
				r.Get("/publication/reviews", a.publicationHandler("reviews"))
				r.With(rejectEnded).Post("/publication/preview", a.publicationHandler("preview"))
				r.With(rejectEnded).Post("/publication/approve", a.publicationHandler("approve"))
				r.Get("/publication/reviews/{reviewId}/receipts", a.publicationHandler("receipts"))
				r.With(rejectEnded).Post("/publication/reviews/{reviewId}/run", a.publicationHandler("run"))
				r.Post("/publication/reviews/{reviewId}/verify", a.publicationHandler("verify"))
				// Reading Jira as the facilitator, and copying chosen issues
				// into the queue. The org is the room's; the connection is
				// the caller's in that org.
				r.With(rejectEnded, a.requireJira).Post("/jira/search", a.handleJiraSearch)
				r.With(rejectEnded, a.requireJira).Post("/jira/import", a.handleJiraImport)
				// Writing saved estimates to Jira, as the facilitator. Ended
				// rooms too: a room saved and ended is still written afterwards.
				r.With(a.requireJira).Post("/jira/write", a.handleJiraWrite)
			})
			// What has UI to frame in this room. Open to anyone in it,
			// guests included: it names installs and their grants, and a
			// grant is not a secret — the host re-checks every one of them
			// at the effect. It hangs off the room rather than off /api
			// because the room is what fixes the org: the list is one
			// tenant's install inventory, and a link guest has no org
			// membership from which any other org could be resolved.
			r.Get("/plugins/panels", a.handlePluginPanels)
			// The export is the room's whole history in one file, including
			// every meeting it has held. Membership is not enough for it once
			// a link guest can be a caller here.
			r.With(rejectLinkPrincipal).Get("/export.csv", a.handleExportCSV)
			// Who has asked the caller for help, and whom the caller asked.
			// Per caller, because the envelope is the room's. A link guest is
			// neither asked nor asking, so it has nothing to read here.
			r.With(rejectLinkPrincipal).Get("/mentions", a.handleSessionMentions)
			r.With(rejectLinkPrincipal, rejectEnded).Get("/standup-suggestion", a.handleStandupSuggestion)
			// The one action dispatcher, mounted for every method so the
			// dispatcher itself decides 404-vs-405. Kind actions are resolved
			// against this session's own kind, so two kinds can name an action
			// the same thing without sharing a namespace to collide in.
			r.HandleFunc("/actions/{action}", a.handleAction)
			// Claiming has no facilitator gate by design — it exists for when
			// there is no live facilitator to ask — so it is the one place a
			// link guest could seize the room. Refused here, and again in the
			// UPDATE that store.ClaimFacilitator runs.
			r.With(rejectEnded, rejectLinkPrincipal).Post("/facilitator/claim", a.handleClaimFacilitator)
			// Spectating is a flag on a space member, and a link guest is not
			// one — the toggle has no row to write. Refused rather than
			// silently accepted, so nobody builds on an answer that lied.
			r.With(rejectEnded, rejectLinkPrincipal).Post("/spectator", a.handleSetSpectator)
			// A seat emote is a participate action: open to link guests and
			// embedded sessions, never stored, rate limited per person.
			r.With(rejectEnded).Post("/emote", a.handleEmote)
			// Whether others may throw at the caller. Open to link guests and
			// embedded sessions too: it writes only the caller's own row.
			r.With(rejectEnded).Put("/throw-pref", a.handleThrowPref)
			// Signed links. Any member may see how many links a room has and
			// how often they have been used; only the facilitator or an owner of
			// the room's space may mint or revoke one, and minting only while
			// the room is still open.
			// A link guest never sees the links to its own room, minted or
			// otherwise: how many exist and how often they have been used is
			// the room's business, not its guests'.
			r.With(rejectLinkPrincipal).Get("/links", a.handleListSessionLinks)
			r.With(rejectEnded, rejectLinkPrincipal, a.requireFacilitatorOrSpaceOwner).Post("/links", a.handleCreateSessionLink)
			r.With(rejectLinkPrincipal, a.requireFacilitatorOrSpaceOwner).Delete("/links/{linkId}", a.handleRevokeSessionLink)
			r.Group(func(r chi.Router) {
				r.Use(rejectEnded)
				r.Use(rejectLinkPrincipal)
				r.Use(requireFacilitator)
				r.Post("/facilitator", a.handleTransferFacilitator)
				// The room's throws switch. A link guest is never the
				// facilitator, and an embedded client is refused like the
				// other facilitator controls.
				r.Put("/throws", a.handleThrowsEnabled)
				// Ejection from this meeting only. It is the facilitator's
				// hammer, and a much smaller one than the space-level
				// removal, which is the owner's.
				r.Post("/participants/{userId}/remove", a.handleRemoveParticipant)
			})
			// Close and reopen sit outside the rejectEnded group. Reopen is
			// the one write that only makes sense on an ended session, and
			// close stays idempotent — a second DELETE is a no-op 204, which
			// the handler enforces itself.
			r.Group(func(r chi.Router) {
				r.Use(rejectLinkPrincipal)
				r.Use(requireFacilitator)
				r.Delete("/", a.handleCloseSession)
				r.Post("/reopen", a.handleReopenSession)
			})
		})
	})

	r.With(resolvePrincipal(a.users, mode == ModeOIDC, a.embedBearer(wsProtocolBearer))).Get("/ws", a.handleWS)

	// The compatibility shim for links minted before space URLs carried an
	// org. It is mounted as a real route rather than left to the catch-all
	// below, because the catch-all would simply serve the app shell to a path
	// the client router no longer knows. Everything it cannot resolve — an
	// anonymous caller, a link guest — falls through to that same shell, so
	// mounting it changes nothing for anyone it does not redirect.
	r.With(resolvePrincipal(a.users, mode == ModeOIDC, nil)).Get("/s/{slug}", a.legacySpaceRedirect(spa))

	r.NotFound(spa)

	return &Handler{Handler: root, hub: a.hub, stopBackground: stopBackground, background: background}
}

func limitAPIRequestBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The bundle upload is not buffered here, before anybody is known:
		// its handler reads it under bundle.MaxUpload, behind the curator gate.
		if isBundleUpload(r) {
			next.ServeHTTP(w, r)
			return
		}
		bounded := http.MaxBytesReader(w, r.Body, httprequest.MaxJSONBody)
		body, err := io.ReadAll(bounded)
		bounded.Close()
		if err != nil {
			httprequest.WriteDecodeError(w, err, `{"error":"could not read request body"}`)
			return
		}
		r.Body = io.NopCloser(bytes.NewReader(body))
		next.ServeHTTP(w, r)
	})
}

// requireJSONBody rejects non-GET requests whose body is not declared JSON,
// which blocks cross-site form posts.
func requireJSONBody(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.ContentLength < 0 {
			// Length unknown: a proxy that drops Content-Length on a body-less
			// POST (Cloudflare Tunnel does) sends -1 for what is really empty.
			// Peek one byte, and put it back for the handler if there was one.
			var first [1]byte
			n, _ := io.ReadFull(r.Body, first[:])
			if n == 0 {
				r.ContentLength = 0
			} else {
				r.Body = struct {
					io.Reader
					io.Closer
				}{io.MultiReader(bytes.NewReader(first[:n]), r.Body), r.Body}
			}
		}
		if r.Method != http.MethodGet && r.ContentLength != 0 && !isBundleUpload(r) {
			ct := r.Header.Get("Content-Type")
			if !strings.HasPrefix(ct, "application/json") {
				http.Error(w, `{"error":"content-type must be application/json"}`, http.StatusUnsupportedMediaType)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// custodyScope hands the custody package what the org gates already
// established: which org this request is scoped to, and who is acting. It is
// the only bridge between the two packages, and it means no custody handler
// ever reads a route parameter to decide which org it is acting on.
func (a *app) custodyScope(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, _ := PrincipalFrom(r.Context())
		org := orgFrom(r.Context())
		ctx := custody.WithScope(r.Context(), custody.Scope{
			OrgID: org.ID, OrgSlug: org.Slug, ActorID: p.UserID,
		})
		next.ServeHTTP(w, r.WithContext(ctx))
	})
}

// resolveOrg hands a handler the org a space is created in when the caller did
// not name one, or answers the request itself and reports false.
func (a *app) resolveOrg(w http.ResponseWriter, r *http.Request) (store.Org, bool) {
	org, err := a.org(r.Context())
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return store.Org{}, false
	}
	return org, true
}

// org is the default org: the one an instance that has never been divided
// puts everything in. It is read once and cached rather than resolved at
// wiring time, because a pool is lazy — Router must not require a reachable
// database to hand back a handler.
func (a *app) org(ctx context.Context) (store.Org, error) {
	a.orgMu.Lock()
	defer a.orgMu.Unlock()
	if a.defaultOrg.ID != "" {
		return a.defaultOrg, nil
	}
	org, err := a.orgs.Default(ctx)
	if err != nil {
		return store.Org{}, err
	}
	a.defaultOrg = org
	return org, nil
}

func (a *app) orgID(ctx context.Context) (string, error) {
	org, err := a.org(ctx)
	return org.ID, err
}
