// Package main is the entry point for the Parley server: it loads configuration,
// wires the HTTP router, and runs the process until shutdown.
package main

import (
	"context"
	"crypto/ed25519"
	cryptofips "crypto/fips140"
	"encoding/base64"
	"flag"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/api"
	"github.com/lets-parley/parley/internal/api/custody"
	"github.com/lets-parley/parley/internal/auth"
	"github.com/lets-parley/parley/internal/db"
	"github.com/lets-parley/parley/internal/jira"
	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/store"
)

// version is stamped at build time with -ldflags "-X main.version=…". An
// unstamped developer build honestly reports "dev".
var version = "dev"

type config struct {
	DatabaseURL string
	// DBSSLMode is the sslmode DATABASE_URL resolves to, echoed on the boot
	// line so an operator can confirm the database session is encrypted.
	DBSSLMode string
	// DBRootCert is the sslrootcert the server certificate is verified
	// against. Empty with sslmode=require means no verification at all.
	DBRootCert string
	Port       string
	// BindAddr is a bare host or IP prepended to PORT. Empty listens on every
	// interface. IPv6 literals are accepted; a host:port form is not.
	BindAddr string
	BaseURL  *url.URL
	// BaseURLSet is whether the operator named BASE_URL rather than taking the
	// localhost default, which is no address to put on a share card.
	BaseURLSet bool
	LogLevel   slog.Level
	AuthMode   string
	OIDC       auth.Config
	// DefaultOrgClaim, when set, points the default org at an identity-provider
	// group so a fresh instance has something for a claim to match.
	DefaultOrgClaim string
	// BootstrapAdmin is the (issuer, subject) pair granted admin of the
	// default org at its first sign-in.
	BootstrapAdmin api.BootstrapAdmin
	// MaxOrgsPerUser caps the orgs a non-operator may create; zero leaves
	// the api default.
	MaxOrgsPerUser    int
	TrustProxy        bool
	TrustedProxyCIDRs []netip.Prefix
	Limits            abuseLimits
	// PluginSecretKey is the base64 32-byte key plugin secrets are encrypted
	// with. Empty means secrets are unavailable, and a plugin that asks for
	// them fails to install rather than storing them in the clear.
	PluginSecretKey string
	// PluginSecretKeyPrevious is the key PLUGIN_SECRET_KEY replaced. It only
	// opens, so secrets sealed under it stay readable until "parley secrets reseal".
	PluginSecretKeyPrevious string
	// JiraClientID and JiraClientSecret are the operator's Atlassian OAuth
	// app (JIRA_OAUTH_CLIENT_ID, JIRA_OAUTH_CLIENT_SECRET): both or neither.
	JiraClientID, JiraClientSecret string
	// StandupWebhookHosts is the allowlist a space's standup webhook URL
	// must match, from STANDUP_WEBHOOK_HOSTS. Empty allows no webhook.
	StandupWebhookHosts []string
	// SessionIdleTTL is how long a quiet session survives; SessionMaxTTL is
	// the absolute lifetime from the moment the token was issued, which no
	// amount of activity extends.
	SessionIdleTTL time.Duration
	SessionMaxTTL  time.Duration
	// PluginEventRetention is how long a fully-delivered plugin event is kept.
	PluginEventRetention time.Duration
	// PluginDir is where loose bundle files are read from and *.parley
	// bundles are imported from at boot. Empty means only bundles already in
	// plugin_bundles are served; the host runs either way, and compiles a
	// module only when an enabled install is first called.
	PluginDir string
	// PluginTrustedKeys are the Ed25519 keys a .parley bundle may be signed
	// by, from PLUGIN_TRUSTED_KEYS. PluginAllowUnsigned also admits unsigned
	// bundles; it is off unless PLUGIN_ALLOW_UNSIGNED is true.
	PluginTrustedKeys   []ed25519.PublicKey
	PluginAllowUnsigned bool
	// PluginLimits is the containment budget one plugin call gets.
	PluginLimits plugin.HostConfig
	// MetricsEnabled mounts an unauthenticated Prometheus exposition at
	// /metrics. Off by default.
	MetricsEnabled bool
	// JoinCodeLookup serves POST /api/join-codes/lookup (JOIN_CODE_LOOKUP,
	// default on).
	JoinCodeLookup bool
	// WhiteboardEnabled offers the whiteboard room (WHITEBOARD_ENABLED,
	// default off).
	WhiteboardEnabled bool
	// EmbedProviders are the meeting clients Parley may run inside. Empty,
	// the default, means the embedded session does not exist.
	EmbedProviders []api.EmbedProvider
}

type abuseLimits = api.Limits

func loadConfig() (config, error) {
	// The file is merged first and only fills gaps: everything below reads the
	// environment, and the environment still wins.
	if err := applyConfigFile(); err != nil {
		return config{}, fmt.Errorf("PARLEY_CONFIG_FILE is not usable: %w", err)
	}

	cfg := config{
		Port:     envOr("PORT", "8080"),
		BindAddr: envOr("BIND_ADDR", ""),
	}
	if err := validateBindAddr(cfg.BindAddr); err != nil {
		return cfg, err
	}

	cfg.DatabaseURL = os.Getenv("DATABASE_URL")
	if cfg.DatabaseURL == "" {
		return cfg, fmt.Errorf("DATABASE_URL is not set — set it to a Postgres connection string, e.g. postgres://parley:secret@localhost:5432/parley")
	}

	// pgx defaults sslmode to "prefer", which negotiates TLS if the server
	// offers it and quietly drops to plaintext if it does not. Refuse that
	// rather than let a deployment discover it was unencrypted all along.
	sslMode, rootCert, err := db.TLSSettings(cfg.DatabaseURL)
	if err != nil {
		return cfg, err
	}
	cfg.DBSSLMode, cfg.DBRootCert = sslMode, rootCert
	allowPlaintext, err := strconv.ParseBool(envOr("DATABASE_ALLOW_PLAINTEXT", "false"))
	if err != nil {
		return cfg, fmt.Errorf("DATABASE_ALLOW_PLAINTEXT %q is not a boolean — use true or false", os.Getenv("DATABASE_ALLOW_PLAINTEXT"))
	}
	if err := db.CheckTLS(cfg.DBSSLMode, allowPlaintext); err != nil {
		return cfg, err
	}

	rawBase := envOr("BASE_URL", "http://localhost:8080")
	base, err := url.Parse(rawBase)
	if err != nil || base.Scheme == "" || base.Host == "" {
		return cfg, fmt.Errorf("BASE_URL %q is not a valid URL — set it to the address users reach this server at, e.g. http://localhost:8080", rawBase)
	}
	cfg.BaseURL = base
	cfg.BaseURLSet = os.Getenv("BASE_URL") != ""

	cfg.EmbedProviders, err = api.ParseEmbedProviders(os.Getenv("EMBED_PROVIDERS"), os.Getenv("MEET_CLOUD_PROJECT_NUMBER"))
	if err != nil {
		return cfg, err
	}
	if len(cfg.EmbedProviders) > 0 && base.Scheme != "https" {
		return cfg, fmt.Errorf("EMBED_PROVIDERS is set but BASE_URL %q is not https — meeting clients only frame HTTPS pages, so serve Parley over HTTPS or unset EMBED_PROVIDERS", rawBase)
	}

	switch lv := strings.ToLower(envOr("LOG_LEVEL", "info")); lv {
	case "debug":
		cfg.LogLevel = slog.LevelDebug
	case "info":
		cfg.LogLevel = slog.LevelInfo
	case "warn":
		cfg.LogLevel = slog.LevelWarn
	case "error":
		cfg.LogLevel = slog.LevelError
	default:
		return cfg, fmt.Errorf("LOG_LEVEL %q is not one of debug, info, warn, error", lv)
	}

	// Only meaningful behind a proxy that sets the header itself. Exposed
	// directly, trusting it lets a caller pick their own address and walk
	// straight through the room-code throttle.
	trust, err := strconv.ParseBool(envOr("TRUST_PROXY_HEADERS", "false"))
	if err != nil {
		return cfg, fmt.Errorf("TRUST_PROXY_HEADERS %q is not a boolean — use true or false", os.Getenv("TRUST_PROXY_HEADERS"))
	}
	cfg.TrustProxy = trust
	if trust {
		raw := strings.TrimSpace(os.Getenv("TRUSTED_PROXY_CIDRS"))
		if raw == "" {
			return cfg, fmt.Errorf("TRUSTED_PROXY_CIDRS is not set — TRUST_PROXY_HEADERS=true needs the CIDRs of every trusted proxy hop")
		}
		for _, value := range strings.Split(raw, ",") {
			prefix, err := netip.ParsePrefix(strings.TrimSpace(value))
			if err != nil {
				return cfg, fmt.Errorf("TRUSTED_PROXY_CIDRS contains invalid CIDR %q", strings.TrimSpace(value))
			}
			// A default route — 0.0.0.0/0 or ::/0 — trusts a forwarded
			// client address from every host that can reach the socket,
			// which is the bypass TRUST_PROXY_HEADERS exists to prevent
			// wearing a value. Refused specifically, and only this: a wide
			// prefix like a /16 is a legitimate pod CIDR behind a
			// NetworkPolicy, and refusing that would break the only
			// configuration Kubernetes leaves you.
			if prefix.Bits() == 0 {
				return cfg, fmt.Errorf("TRUSTED_PROXY_CIDRS contains %q, a default route — that trusts X-Forwarded-For from every address, which is the throttle bypass TRUST_PROXY_HEADERS exists to prevent. List only the proxy hops", strings.TrimSpace(value))
			}
			cfg.TrustedProxyCIDRs = append(cfg.TrustedProxyCIDRs, prefix.Masked())
		}
	}

	limits := []struct {
		name     string
		fallback int
		set      func(int)
	}{
		{"IDENTITY_IP_HOURLY_LIMIT", 50, func(v int) { cfg.Limits.IdentityIPHourly = v }},
		{"IDENTITY_GLOBAL_HOURLY_LIMIT", 500, func(v int) { cfg.Limits.IdentityGlobalHourly = v }},
		{"LINK_REDEMPTION_IP_HOURLY_LIMIT", 50, func(v int) { cfg.Limits.LinkRedemptionIPHourly = v }},
		{"SPACE_LIMIT_PER_IDENTITY", 50, func(v int) { cfg.Limits.SpacesPerIdentity = v }},
		{"SESSION_LIMIT_PER_SPACE", 500, func(v int) { cfg.Limits.SessionsPerSpace = v }},
		{"DECK_LIMIT_PER_SPACE", 20, func(v int) { cfg.Limits.DecksPerSpace = v }},
		{"KUDO_LIMIT_PER_SPACE", 500, func(v int) { cfg.Limits.KudosPerSpace = v }},
		{"STORY_LIMIT_PER_SESSION", 500, func(v int) { cfg.Limits.StoriesPerSession = v }},
		{"LINK_LIMIT_PER_SESSION", 20, func(v int) { cfg.Limits.LinksPerSession = v }},
		{"WS_MAX_PER_TOKEN", 8, func(v int) { cfg.Limits.WSMaxPerToken = v }},
	}
	for _, limit := range limits {
		raw := envOr(limit.name, strconv.Itoa(limit.fallback))
		value, err := strconv.Atoi(raw)
		if err != nil || value <= 0 {
			return cfg, fmt.Errorf("%s %q is not a positive integer", limit.name, raw)
		}
		limit.set(value)
	}

	for _, ttl := range []struct {
		name string
		def  string
		set  func(time.Duration)
	}{
		{"SESSION_IDLE_TTL", "2160h", func(d time.Duration) { cfg.SessionIdleTTL = d }},
		{"SESSION_MAX_TTL", "2160h", func(d time.Duration) { cfg.SessionMaxTTL = d }},
	} {
		value, err := time.ParseDuration(envOr(ttl.name, ttl.def))
		if err != nil || value <= 0 {
			return cfg, fmt.Errorf("%s %q is not a positive duration — use a Go duration such as 2160h", ttl.name, os.Getenv(ttl.name))
		}
		ttl.set(value)
	}

	cfg.PluginSecretKey = strings.TrimSpace(os.Getenv("PLUGIN_SECRET_KEY"))
	cfg.PluginSecretKeyPrevious = strings.TrimSpace(os.Getenv("PLUGIN_SECRET_KEY_PREVIOUS"))
	cfg.JiraClientID = strings.TrimSpace(os.Getenv("JIRA_OAUTH_CLIENT_ID"))
	cfg.JiraClientSecret = strings.TrimSpace(os.Getenv("JIRA_OAUTH_CLIENT_SECRET"))
	if (cfg.JiraClientID == "") != (cfg.JiraClientSecret == "") {
		return cfg, fmt.Errorf("JIRA_OAUTH_CLIENT_ID and JIRA_OAUTH_CLIENT_SECRET must be set together or not at all")
	}
	if cfg.PluginSecretKeyPrevious != "" && cfg.PluginSecretKey == "" {
		return cfg, fmt.Errorf("PLUGIN_SECRET_KEY_PREVIOUS is set but PLUGIN_SECRET_KEY is not — set the new key in PLUGIN_SECRET_KEY and keep the old one only in PLUGIN_SECRET_KEY_PREVIOUS")
	}
	if cfg.PluginSecretKey != "" {
		if _, err := plugin.NewCipher(cfg.PluginSecretKey); err != nil {
			return cfg, fmt.Errorf("PLUGIN_SECRET_KEY is not usable: %w", err)
		}
		if _, err := plugin.NewRotatingCipher(cfg.PluginSecretKey, cfg.PluginSecretKeyPrevious); err != nil {
			return cfg, fmt.Errorf("PLUGIN_SECRET_KEY_PREVIOUS is not usable — it must be the old base64 32-byte key and differ from PLUGIN_SECRET_KEY, or be unset: %w", err)
		}
	}
	for _, host := range strings.Split(os.Getenv("STANDUP_WEBHOOK_HOSTS"), ",") {
		if host = strings.TrimSpace(host); host == "" {
			continue
		}
		if err := plugin.ValidateAllowPattern(host); err != nil {
			return cfg, fmt.Errorf("STANDUP_WEBHOOK_HOSTS is not usable — list hostnames separated by commas, each optionally starting with \"*.\": %w", err)
		}
		cfg.StandupWebhookHosts = append(cfg.StandupWebhookHosts, host)
	}
	retention, err := time.ParseDuration(envOr("PLUGIN_EVENT_RETENTION", "168h"))
	if err != nil || retention <= 0 {
		return cfg, fmt.Errorf("PLUGIN_EVENT_RETENTION %q is not a positive duration — use a Go duration such as 168h", os.Getenv("PLUGIN_EVENT_RETENTION"))
	}

	cfg.PluginDir = strings.TrimSpace(os.Getenv("PLUGIN_DIR"))
	for _, raw := range strings.Split(os.Getenv("PLUGIN_TRUSTED_KEYS"), ",") {
		if raw = strings.TrimSpace(raw); raw == "" {
			continue
		}
		key, err := base64.StdEncoding.DecodeString(raw)
		if err != nil || len(key) != ed25519.PublicKeySize {
			return cfg, fmt.Errorf("PLUGIN_TRUSTED_KEYS entry %q is not a base64 Ed25519 public key — use the contents of a .pub file from \"parley plugin keygen\"", raw)
		}
		cfg.PluginTrustedKeys = append(cfg.PluginTrustedKeys, ed25519.PublicKey(key))
	}
	switch v := envOr("PLUGIN_ALLOW_UNSIGNED", "false"); v {
	case "true", "false":
		cfg.PluginAllowUnsigned = v == "true"
	default:
		return cfg, fmt.Errorf("PLUGIN_ALLOW_UNSIGNED %q is not true or false", v)
	}
	callTimeout, err := time.ParseDuration(envOr("PLUGIN_CALL_TIMEOUT", plugin.DefaultCallTimeout.String()))
	if err != nil || callTimeout <= 0 {
		return cfg, fmt.Errorf("PLUGIN_CALL_TIMEOUT %q is not a positive duration — use a Go duration such as 2s", os.Getenv("PLUGIN_CALL_TIMEOUT"))
	}
	cfg.PluginLimits.CallTimeout = callTimeout
	for _, limit := range []struct {
		name string
		def  int
		set  func(int)
	}{
		{"PLUGIN_MEMORY_PAGES", int(plugin.DefaultMemoryPages), func(v int) { cfg.PluginLimits.MemoryPages = uint32(v) }},
		{"PLUGIN_MAX_CONCURRENT_CALLS", plugin.DefaultMaxConcurrent, func(v int) { cfg.PluginLimits.MaxConcurrentCalls = v }},
		{"PLUGIN_MAX_CALLS_PER_PLUGIN", plugin.DefaultPerInstall, func(v int) { cfg.PluginLimits.MaxConcurrentPerInstall = v }},
		{"PLUGIN_MODULE_CACHE_SIZE", plugin.DefaultCachedModules, func(v int) { cfg.PluginLimits.MaxCachedModules = v }},
	} {
		raw := envOr(limit.name, strconv.Itoa(limit.def))
		value, err := strconv.Atoi(raw)
		if err != nil || value <= 0 {
			return cfg, fmt.Errorf("%s %q is not a positive integer", limit.name, raw)
		}
		limit.set(value)
	}
	cfg.PluginEventRetention = retention

	metricsEnabled, err := strconv.ParseBool(envOr("METRICS_ENABLED", "false"))
	if err != nil {
		return cfg, fmt.Errorf("METRICS_ENABLED %q is not a boolean — use true or false", os.Getenv("METRICS_ENABLED"))
	}
	cfg.MetricsEnabled = metricsEnabled

	joinCodeLookup, err := strconv.ParseBool(envOr("JOIN_CODE_LOOKUP", "true"))
	if err != nil {
		return cfg, fmt.Errorf("JOIN_CODE_LOOKUP %q is not a boolean — use true or false", os.Getenv("JOIN_CODE_LOOKUP"))
	}
	cfg.JoinCodeLookup = joinCodeLookup

	whiteboard, err := strconv.ParseBool(envOr("WHITEBOARD_ENABLED", "false"))
	if err != nil {
		return cfg, fmt.Errorf("WHITEBOARD_ENABLED %q is not a boolean — use true or false", os.Getenv("WHITEBOARD_ENABLED"))
	}
	cfg.WhiteboardEnabled = whiteboard

	if raw := os.Getenv("PARLEY_MAX_ORGS_PER_USER"); raw != "" {
		value, err := strconv.Atoi(raw)
		if err != nil || value <= 0 {
			return cfg, fmt.Errorf("PARLEY_MAX_ORGS_PER_USER %q is not a positive integer", raw)
		}
		cfg.MaxOrgsPerUser = value
	}

	switch mode := strings.ToLower(envOr("AUTH_MODE", api.ModeOpen)); mode {
	case api.ModeOpen:
		cfg.AuthMode = api.ModeOpen
	case api.ModeOIDC:
		cfg.AuthMode = api.ModeOIDC
		cfg.OIDC = auth.Config{
			Issuer:       os.Getenv("OIDC_ISSUER"),
			ClientID:     os.Getenv("OIDC_CLIENT_ID"),
			ClientSecret: os.Getenv("OIDC_CLIENT_SECRET"),
			RedirectURL:  strings.TrimSuffix(base.String(), "/") + "/auth/callback",
			Scopes:       strings.Fields(envOr("OIDC_SCOPES", "profile email")),
			OrgClaim:     envOr("OIDC_ORG_CLAIM", auth.DefaultOrgClaim),
		}
		cfg.DefaultOrgClaim = strings.TrimSpace(os.Getenv("PARLEY_DEFAULT_ORG_CLAIM"))
		// The (issuer, subject) pair is the identity — 0009_federated_identity
		// makes it so, and the users row does not exist until this person
		// first signs in. Half a pair can never match, and a bootstrap admin
		// that silently never matches leaves an instance with no way to make
		// its first org, so it is refused rather than read loosely.
		if raw := strings.TrimSpace(os.Getenv("PARLEY_BOOTSTRAP_ADMIN")); raw != "" {
			issuer, subject, ok := strings.Cut(raw, "|")
			if !ok || issuer == "" || subject == "" || strings.Contains(subject, "|") {
				return cfg, fmt.Errorf("PARLEY_BOOTSTRAP_ADMIN %q is not an issuer and subject pair — use the form https://idp.example/realm|the-sub-claim", raw)
			}
			cfg.BootstrapAdmin = api.BootstrapAdmin{Issuer: issuer, Subject: subject}
		}
		// No client secret: the provider registration is a public client and
		// PKCE alone ties the code to this browser, which is how Keycloak,
		// Zitadel and Entra register an app of this shape by default.
		for name, v := range map[string]string{
			"OIDC_ISSUER":    cfg.OIDC.Issuer,
			"OIDC_CLIENT_ID": cfg.OIDC.ClientID,
		} {
			if v == "" {
				return cfg, fmt.Errorf("%s is not set — AUTH_MODE=oidc needs it", name)
			}
		}
		if u, err := url.Parse(cfg.OIDC.Issuer); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
			return cfg, fmt.Errorf("OIDC_ISSUER %q is not a URL — use the issuer's base address, the one that serves /.well-known/openid-configuration", cfg.OIDC.Issuer)
		}
	default:
		return cfg, fmt.Errorf("AUTH_MODE %q is not one of open, oidc", mode)
	}

	return cfg, nil
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// Only known setting names may cross the diagnostic boundary. A loader or
// driver error may contain credentials even before its first space.
func checkConfigSetting(err error) string {
	key, _, _ := strings.Cut(err.Error(), " ")
	switch key {
	case "JIRA_OAUTH_CLIENT_ID":
		return "JIRA_OAUTH_CLIENT_ID and JIRA_OAUTH_CLIENT_SECRET"
	case "EMBED_PROVIDERS":
		return "EMBED_PROVIDERS, MEET_CLOUD_PROJECT_NUMBER and BASE_URL"
	case "PARLEY_CONFIG_FILE", "BIND_ADDR", "DATABASE_URL", "DATABASE_ALLOW_PLAINTEXT",
		"BASE_URL", "LOG_LEVEL", "TRUST_PROXY_HEADERS", "TRUSTED_PROXY_CIDRS",
		"IDENTITY_IP_HOURLY_LIMIT", "IDENTITY_GLOBAL_HOURLY_LIMIT", "LINK_REDEMPTION_IP_HOURLY_LIMIT",
		"SPACE_LIMIT_PER_IDENTITY", "SESSION_LIMIT_PER_SPACE", "DECK_LIMIT_PER_SPACE",
		"KUDO_LIMIT_PER_SPACE", "STORY_LIMIT_PER_SESSION", "LINK_LIMIT_PER_SESSION", "WS_MAX_PER_TOKEN",
		"SESSION_IDLE_TTL", "SESSION_MAX_TTL", "PLUGIN_SECRET_KEY",
		"PLUGIN_SECRET_KEY_PREVIOUS", "STANDUP_WEBHOOK_HOSTS", "PLUGIN_EVENT_RETENTION",
		"PLUGIN_TRUSTED_KEYS", "PLUGIN_ALLOW_UNSIGNED", "PLUGIN_CALL_TIMEOUT", "PLUGIN_MEMORY_PAGES",
		"PLUGIN_MAX_CONCURRENT_CALLS", "PLUGIN_MAX_CALLS_PER_PLUGIN", "PLUGIN_MODULE_CACHE_SIZE",
		"METRICS_ENABLED", "JOIN_CODE_LOOKUP", "WHITEBOARD_ENABLED", "PARLEY_MAX_ORGS_PER_USER",
		"PARLEY_BOOTSTRAP_ADMIN", "OIDC_ISSUER", "OIDC_CLIENT_ID", "AUTH_MODE":
		return key
	}
	return "configuration file or environment"
}

func main() {
	// flag.Parse stops at the first positional argument. Never let a
	// misplaced check flag dispatch a command such as secrets reseal.
	for _, arg := range os.Args[1:] {
		name, value, explicit := strings.Cut(arg, "=")
		if name == "-check-config" || name == "--check-config" {
			if len(os.Args) != 2 || (explicit && value != "true") {
				slog.New(slog.NewJSONHandler(os.Stdout, nil)).Error("FATAL: run -check-config on its own")
				os.Exit(1)
			}
		}
	}
	if len(os.Args) > 1 && os.Args[1] == "plugin" {
		os.Exit(runPlugin(os.Args[2:], os.Stdout, os.Stderr))
	}
	healthcheck := flag.Bool("healthcheck", false, "probe the running server's /readyz and exit 0 if ready")
	checkConfig := flag.Bool("check-config", false, "validate settings without starting the server or testing connectivity")
	showVersion := flag.Bool("version", false, "print the build version and exit")
	flag.Parse()

	if *checkConfig {
		log := slog.New(slog.NewJSONHandler(os.Stdout, nil))
		cfg, err := loadConfig()
		if err != nil {
			log.Error("FATAL: check the configuration setting", "setting", checkConfigSetting(err))
			os.Exit(1)
		}
		// db.Connect parses driver options and local TLS files before dialing.
		if _, err := pgxpool.ParseConfig(cfg.DatabaseURL); err != nil {
			log.Error("FATAL: check DATABASE_URL and local Postgres configuration files")
			os.Exit(1)
		}
		log.Info("configuration valid; connectivity has not been tested")
		return
	}

	if *showVersion {
		fmt.Println(version)
		return
	}

	if *healthcheck {
		os.Exit(runHealthcheck())
	}

	cfg, err := loadConfig()
	if err != nil {
		// Logger is created after loadConfig (it needs LOG_LEVEL). Emit JSON
		// FATAL on stdout the same way later boot failures do.
		slog.New(slog.NewJSONHandler(os.Stdout, nil)).Error("FATAL: configuration is not usable", "error", err)
		os.Exit(1)
	}

	log := slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: cfg.LogLevel}))
	slog.SetDefault(log)

	secureCookies := cfg.BaseURL.Scheme == "https"
	log.Info("boot settings", bootFields(cfg, secureCookies)...)
	if cfg.AuthMode == api.ModeOIDC {
		log.Info("sign-in via identity provider",
			"issuer", cfg.OIDC.Issuer,
			"redirect_url", cfg.OIDC.RedirectURL,
			"scopes", strings.Join(cfg.OIDC.Scopes, " "),
		)
	}
	warnAboutDatabaseTLS(cfg, log)
	if secureCookies {
		log.Warn("BASE_URL is https: the app must actually be reached over HTTPS, or browsers will silently drop the session cookie and logins will appear to succeed but never persist")
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	pool, err := db.Connect(ctx, cfg.DatabaseURL, log)
	if err != nil {
		log.Error("FATAL: could not connect to Postgres — check DATABASE_URL and that the database is running", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	// Safe to run on every replica at once: Migrate serializes behind an
	// advisory lock, so simultaneous boots wait rather than race.
	if err := db.Migrate(ctx, pool, log, db.MigrationsFS); err != nil {
		log.Error("FATAL: database migration failed", "error", err)
		os.Exit(1)
	}

	// Bootstrap, after the migration that creates the default org and before
	// the first request can map a claim against it.
	if cfg.DefaultOrgClaim != "" {
		if err := (&store.Orgs{Pool: pool}).SetClaimValue(ctx, store.DefaultOrgSlug, cfg.DefaultOrgClaim); err != nil {
			log.Error("FATAL: could not point the default org at PARLEY_DEFAULT_ORG_CLAIM", "error", err)
			os.Exit(1)
		}
	}

	// The plugin foundations. Nothing runs a plugin yet — the outbox and job
	// workers get their handlers from the plugin host — but retention and the
	// quota reconciliation pass are the instance's own housekeeping and run
	// from the start, so the tables cannot grow unbounded before the host
	// arrives.
	plugins, err := pluginSecrets(ctx, pool, cfg, log)
	if err != nil {
		log.Error("FATAL: PLUGIN_SECRET_KEY is not usable", "error", err)
		os.Exit(1)
	}
	if flag.Arg(0) == "secrets" && flag.Arg(1) == "reseal" {
		os.Exit(runReseal(ctx, plugins, log))
	}
	if flag.NArg() > 0 {
		log.Error("FATAL: unknown command — the only command is \"secrets reseal\"", "args", flag.Args())
		os.Exit(1)
	}
	logJiraConfig(cfg, log)
	go plugins.RunRetention(ctx, cfg.PluginEventRetention, time.Hour, log)
	// Expired session tokens on the same hourly cadence. A row stops
	// resolving the moment it lapses, but without this nothing ever deletes
	// it, and the table only grows.
	go sessionSweeper(pool, cfg).RunSessionSweep(ctx, time.Hour, log)
	// Audit records past an org's chosen window, also hourly.
	go auditPruner(pool).RunAuditPrune(ctx, time.Hour, log)

	// The bundle store, then the host, and with it the outbox and job
	// handlers. The host runs whether or not PLUGIN_DIR is set: bundles live
	// in plugin_bundles too, and no module is compiled until an enabled
	// install is first called. The import never stops a boot; a refused file
	// is logged and skipped.
	bundles := pluginBundles(pool, cfg, log)
	bundles.Import(ctx, log)
	// Then pin every install made before the catalog to the stored bundle
	// for its name and version. One that matches nothing keeps running from
	// loose files, shown as "not in catalog"; a failure here never stops a
	// boot.
	if err := plugins.PinInstalls(ctx, bundles.TrustedKeyIDs(), log); err != nil {
		log.Error("could not pin plugin installs to their stored bundles", "error", err)
	}
	runtime := plugin.NewRuntime(plugins, bundles, cfg.PluginLimits, log)
	// Deferred after pool.Close, so it runs first: the workers have returned
	// before the pool they query is closed.
	defer runtime.Close()
	runtime.Start(ctx)

	opts := apiOptions(ctx, cfg, secureCookies, plugins, runtime.Host, bundles)
	if opts.OIDC != nil {
		// A one-time, non-gating diagnostic. A wrong issuer otherwise passes
		// every automated check and only surfaces when a person tries to sign
		// in, because discovery is deferred and /readyz deliberately ignores
		// it. This says so in the log without making the identity provider a
		// dependency of starting up.
		startIdentityProbe(ctx, log, opts.OIDC)
	}

	handler := api.Router(pool, opts)
	defer handler.Shutdown()
	srv := newHTTPServer(cfg.BindAddr, cfg.Port, handler)

	drained := make(chan struct{})
	go func() {
		defer close(drained)
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		handler.Shutdown()
		srv.Shutdown(shutCtx)
	}()

	log.Info("listening", "addr", srv.Addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Error("FATAL: server exited", "error", err)
		os.Exit(1)
	}
	// ListenAndServe returns the moment Shutdown is called, not when it has
	// finished. Returning here would run the deferred pool.Close under
	// requests still being drained.
	<-drained
	log.Info("shut down cleanly")
}

// pluginBundles is the bundle store main serves plugins from. It is its own
// function so a test can go from loadConfig to a served bundle through the
// same mapping: a trust setting dropped here is dead in the shipped binary.
func pluginBundles(pool *pgxpool.Pool, cfg config, log *slog.Logger) *plugin.BundleStore {
	return &plugin.BundleStore{
		Pool:          pool,
		Dir:           cfg.PluginDir,
		Trusted:       cfg.PluginTrustedKeys,
		AllowUnsigned: cfg.PluginAllowUnsigned,
		Log:           log,
	}
}

// standupScheduleInterval bounds how late a scheduled standup opens.
const standupScheduleInterval = 30 * time.Second

// apiOptions maps a parsed config onto the options the HTTP layer is built
// from. It is a separate function rather than a literal inside main because
// main is the one caller that matters and the one caller no test can reach:
// a field the HTTP layer gates a feature on — PluginDir was exactly this — is
// dead in the shipped binary if this mapping omits it, and every handler test
// that constructs api.Options itself will still pass. Extracted, the mapping
// can be exercised directly, and an app built from it can be driven over HTTP.
func apiOptions(ctx context.Context, cfg config, secureCookies bool, plugins *plugin.Store, pluginHost *plugin.Host, bundles *plugin.BundleStore) api.Options {
	opts := api.Options{
		// The signal context, so SIGTERM stops the cross-replica listener
		// along with everything else rather than leaving it dialing.
		Context:           ctx,
		SecureCookies:     secureCookies,
		AllowedOrigin:     cfg.BaseURL.Scheme + "://" + cfg.BaseURL.Host,
		AuthMode:          cfg.AuthMode,
		TrustProxyHeaders: cfg.TrustProxy,
		Version:           version,
		TrustedProxyCIDRs: cfg.TrustedProxyCIDRs,
		Limits:            cfg.Limits,
		SessionIdleTTL:    cfg.SessionIdleTTL,
		SessionMaxTTL:     cfg.SessionMaxTTL,
		BootstrapAdmin:    cfg.BootstrapAdmin,
		// Without this the cap is always the api default, whatever is set.
		MaxOrgsPerUser: cfg.MaxOrgsPerUser,
		// Without this the plugin UI frame route and the room's panel list
		// both take their empty-directory early return, and the whole plugin
		// UI feature is dead however well the WASM host is wired.
		PluginDir: cfg.PluginDir,
		// The same store the host loads from, so the frame, the panel list
		// and the WASM all come from one source.
		PluginBundles: bundles,
		// The host runs on every boot; the administration surface reads the
		// store and the host's health from these two.
		Plugins:               plugins,
		PluginHost:            pluginHost,
		MetricsEnabled:        cfg.MetricsEnabled,
		DisableJoinCodeLookup: !cfg.JoinCodeLookup,
		WhiteboardEnabled:     cfg.WhiteboardEnabled,
		EmbedProviders:        cfg.EmbedProviders,
		// Scheduled async standups open from this ticker. Every replica runs
		// it; the slot's primary key keeps a slot from opening twice.
		StandupScheduleInterval: standupScheduleInterval,
		// A space owner's webhook URL must match this; delivery also goes
		// through the plugin fetch guard with it as the allowlist.
		StandupWebhookHosts: cfg.StandupWebhookHosts,
		JiraOAuth: jira.Config{ClientID: cfg.JiraClientID, ClientSecret: cfg.JiraClientSecret,
			RedirectURL: strings.TrimSuffix(cfg.BaseURL.String(), "/") + "/auth/jira/callback"},
		Now: time.Now,
	}
	if cfg.BaseURLSet {
		opts.PublicURL = strings.TrimSuffix(cfg.BaseURL.String(), "/") + "/"
	}
	if cfg.AuthMode == api.ModeOIDC {
		// Discovery happens on the first sign-in rather than here: an identity
		// provider that is down should not keep this server from starting.
		opts.OIDC = auth.New(cfg.OIDC)
	}
	return opts
}

// logJiraConfig says why a configured Jira connection is off or paused.
func logJiraConfig(cfg config, log *slog.Logger) {
	switch {
	case cfg.JiraClientID == "":
	case cfg.AuthMode != api.ModeOIDC:
		log.Warn("JIRA_OAUTH_CLIENT_ID is set but the Jira connection is off: it needs AUTH_MODE=oidc, because open mode identifies people by browser cookie only")
	case cfg.PluginSecretKey == "":
		log.Error("JIRA_OAUTH_CLIENT_ID is set but PLUGIN_SECRET_KEY is not: Jira tokens are never stored unencrypted, so the Jira routes answer 503 until it is set")
	}
}

// bootFields is the boot line an operator reads to confirm what this process
// actually parsed, as opposed to what they meant to configure.
// warnAboutDatabaseTLS names the modes that look encrypted and are not the
// whole control. sslmode=require negotiates TLS and then accepts whatever
// certificate is offered, so anyone who can redirect the connection can be
// Postgres.
func warnAboutDatabaseTLS(cfg config, log *slog.Logger) {
	if cfg.DBSSLMode == "require" && cfg.DBRootCert == "" {
		log.Warn("DATABASE_URL uses sslmode=require without sslrootcert: the connection is encrypted but the database server's certificate is never checked, so a redirected connection can be impersonated. Use sslmode=verify-full with sslrootcert pointing at your CA")
	}
}

// fips140Mode is the GODEBUG setting the process is actually running with.
// crypto/fips140.Enabled is true for both "on" and "only"; Enforced is the
// difference, and an operator reading the boot line needs the word, not a bool.
func fips140Mode() string {
	if !cryptofips.Enabled() {
		return "off"
	}
	if cryptofips.Enforced() {
		return "only"
	}
	return "on"
}

func bootFields(cfg config, secureCookies bool) []any {
	fields := []any{
		"version", version,
		"base_url", cfg.BaseURL.String(),
		"cookie_secure", secureCookies,
		"allowed_ws_origin", cfg.BaseURL.Scheme + "://" + cfg.BaseURL.Host,
		"port", cfg.Port,
		"bind_addr", cfg.BindAddr,
		"auth_mode", cfg.AuthMode,
		"db_sslmode", cfg.DBSSLMode,
		"fips140", fips140Mode(),
		"trust_proxy_headers", cfg.TrustProxy,
		"metrics_enabled", cfg.MetricsEnabled,
		"plugin_secrets", cfg.PluginSecretKey != "",
		"standup_webhook_hosts", cfg.StandupWebhookHosts,
		"session_idle_ttl", cfg.SessionIdleTTL.String(),
		"session_max_ttl", cfg.SessionMaxTTL.String(),
		"plugin_event_retention", cfg.PluginEventRetention.String(),
		"plugin_dir", cfg.PluginDir,
		"plugin_call_timeout", cfg.PluginLimits.CallTimeout.String(),
		"plugin_memory_pages", cfg.PluginLimits.MemoryPages,
		"plugin_max_concurrent_calls", cfg.PluginLimits.MaxConcurrentCalls,
		"plugin_max_calls_per_plugin", cfg.PluginLimits.MaxConcurrentPerInstall,
		"ws_max_per_token", cfg.Limits.WSMaxPerToken,
	}
	// "trust_proxy_headers=true" alone does not tell an operator which hops
	// were accepted, and a CIDR that failed to parse is exactly the mistake
	// that makes the whole feature silently do nothing.
	if cfg.TrustProxy {
		cidrs := make([]string, len(cfg.TrustedProxyCIDRs))
		for i, prefix := range cfg.TrustedProxyCIDRs {
			cidrs[i] = prefix.String()
		}
		fields = append(fields, "trusted_proxy_cidrs", cidrs)
	}
	return fields
}

// identityProbeWindow bounds the boot probe. Discovery has its own 15s window;
// this is the outer bound on the goroutine as a whole.
const identityProbeWindow = 20 * time.Second

// identityWarmer is the slice of *auth.Provider the probe needs, so the probe
// can be tested without an identity provider.
type identityWarmer interface {
	Issuer() string
	Warm(context.Context) error
}

// startIdentityProbe runs the probe in the background and returns immediately.
// Awaiting it would delay ListenAndServe by up to the discovery window on every
// boot with a slow identity provider, which is precisely the coupling deferred
// discovery exists to prevent.
func startIdentityProbe(ctx context.Context, log *slog.Logger, provider identityWarmer) {
	go probeIdentityProvider(ctx, log, provider)
}

func probeIdentityProvider(ctx context.Context, log *slog.Logger, provider identityWarmer) {
	ctx, cancel := context.WithTimeout(ctx, identityProbeWindow)
	defer cancel()
	if err := provider.Warm(ctx); err != nil {
		log.Warn("identity provider is not reachable — sign-ins will fail until it recovers, but this does not stop the server and does not affect /readyz",
			"issuer", provider.Issuer(),
			"error", err,
		)
		return
	}
	// Scope the claim: discovery only proves the issuer answered. A wrong
	// client ID or secret still fails later, at token exchange.
	log.Info("identity provider is reachable — discovery succeeded; the client ID and secret are not checked until a sign-in reaches token exchange",
		"issuer", provider.Issuer(),
	)
}

func validateBindAddr(bind string) error {
	if bind == "" {
		return nil
	}
	if net.ParseIP(bindHost(bind)) != nil {
		return nil
	}
	if _, _, err := net.SplitHostPort(bind); err == nil {
		return fmt.Errorf("BIND_ADDR %q must be a host or IP without a port — the port is PORT", bind)
	}
	if !validHostname(bind) {
		return fmt.Errorf("BIND_ADDR %q must be a host or IP without a port — the port is PORT", bind)
	}
	return nil
}

// bindHost returns the host BIND_ADDR names. Bracketed IPv6 literals (`[::1]`)
// are accepted by stripping the brackets so JoinHostPort can re-apply them.
func bindHost(bind string) string {
	if len(bind) >= 2 && bind[0] == '[' && bind[len(bind)-1] == ']' {
		inner := bind[1 : len(bind)-1]
		if net.ParseIP(inner) != nil {
			return inner
		}
	}
	return bind
}

func validHostname(s string) bool {
	if len(s) == 0 || len(s) > 253 {
		return false
	}
	for _, label := range strings.Split(s, ".") {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		for i, r := range label {
			isAlphaNum := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
			isInnerHyphen := r == '-' && i > 0 && i < len(label)-1
			if !isAlphaNum && !isInnerHyphen {
				return false
			}
		}
	}
	return true
}

func listenAddr(bind, port string) string {
	return net.JoinHostPort(bindHost(bind), port)
}

// pluginSecrets builds the plugin store and its cipher. It never rewrites a
// secret: until the operator's "secrets reseal", secrets are written in the
// unbound form an older replica can still open.
func pluginSecrets(ctx context.Context, pool *pgxpool.Pool, cfg config, log *slog.Logger) (*plugin.Store, error) {
	plugins := &plugin.Store{Pool: pool}
	if cfg.PluginSecretKey == "" {
		return plugins, nil
	}
	cipher, err := plugin.NewRotatingCipher(cfg.PluginSecretKey, cfg.PluginSecretKeyPrevious)
	if err != nil {
		return nil, err
	}
	plugins.Cipher = cipher
	if stale, err := plugins.StaleSecrets(ctx); err != nil {
		log.Warn("could not count secrets not yet under the current key", "error", err)
	} else if stale > 0 {
		log.Info("secrets not yet re-sealed under the current key; once every replica runs this version, run: parley secrets reseal", "key_id", cipher.KeyID(), "count", stale)
	}
	return plugins, nil
}

// runReseal is "parley secrets reseal": re-seal every secret under the current
// key, then report how many are still on another key. Only a clean run that
// reports zero remaining makes PLUGIN_SECRET_KEY_PREVIOUS safe to remove.
func runReseal(ctx context.Context, plugins *plugin.Store, log *slog.Logger) int {
	if plugins.Cipher == nil {
		log.Error("FATAL: secrets reseal needs PLUGIN_SECRET_KEY set")
		return 1
	}
	resealed, remaining, err := plugins.ResealSecrets(ctx)
	if err != nil {
		log.Error("FATAL: secrets reseal did not finish; the remaining count is unknown, so keep PLUGIN_SECRET_KEY_PREVIOUS and run it again", "resealed", resealed, "error", err)
		return 1
	}
	if remaining > 0 {
		log.Error("secrets reseal left secrets that do not open under the current key; keep PLUGIN_SECRET_KEY_PREVIOUS until they are re-entered or removed, then run it again", "resealed", resealed, "remaining", remaining)
		return 1
	}
	log.Info("secrets reseal finished", "key_id", plugins.Cipher.KeyID(), "resealed", resealed, "remaining", remaining)
	return 0
}

func healthcheckTarget(bind, port string) string {
	host := bindHost(bind)
	if bind == "" || host == "127.0.0.1" || strings.EqualFold(bind, "localhost") {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port) + "/readyz"
}

func newHTTPServer(bind, port string, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              listenAddr(bind, port),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       120 * time.Second,
	}
}

func healthcheckURL(bind, port string) string {
	return healthcheckTarget(bind, port)
}

func runHealthcheck() int {
	port := envOr("PORT", "8080")
	bind := envOr("BIND_ADDR", "")
	if err := validateBindAddr(bind); err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 1
	}
	client := &http.Client{Timeout: 3 * time.Second}
	resp, err := client.Get(healthcheckURL(bind, port))
	if err != nil {
		fmt.Fprintln(os.Stderr, "not ready:", err)
		return 1
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		fmt.Fprintln(os.Stderr, "not ready: status", resp.StatusCode)
		return 1
	}
	return 0
}

// auditPruner is the store the hourly audit prune runs through. It is its own
// function so TestMainStartsTheAuditPrune can find main's go statement on it:
// a prune nobody starts deletes nothing and no handler test can tell.
func auditPruner(pool *pgxpool.Pool) *custody.Store {
	return &custody.Store{Pool: pool}
}

// sessionSweeper is the store the background sweep runs through. It exists as
// its own function only so a test can assert that the SESSION_IDLE_TTL and
// SESSION_MAX_TTL an operator set actually reach it: a sweep left on the
// package defaults would keep deleting on a ninety-day rule however short the
// configured session is, and nothing else in the process would say so.
func sessionSweeper(pool *pgxpool.Pool, cfg config) *store.Users {
	return &store.Users{
		Pool:    pool,
		IdleTTL: cfg.SessionIdleTTL,
		MaxTTL:  cfg.SessionMaxTTL,
	}
}
