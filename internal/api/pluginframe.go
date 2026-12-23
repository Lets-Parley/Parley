package api

import (
	"context"
	_ "embed"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/lets-parley/parley/internal/plugin"
)

// pluginFramePrefix is the one path on this instance that is allowed to be
// framed. Everything else stays behind X-Frame-Options: DENY.
const pluginFramePrefix = "/plugin-ui"

// pluginFrameCSP is the policy the plugin's UI runs under.
//
// default-src 'none' with connect-src 'none' is what makes a capability grant
// enforceable: the frame cannot fetch, cannot open a socket, cannot beacon.
// Every byte it sees arrives over the MessageChannel port, where the host has
// already redacted it. It is also what makes an air-gapped install work.
//
// script-src and style-src are 'unsafe-inline' rather than 'self' on purpose.
// The frame is sandboxed without allow-same-origin, so its origin is opaque
// and 'self' matches nothing at all — an external script or stylesheet is not
// merely discouraged here, it is unreachable. Inline is therefore the only
// way to deliver the UI, and since the document is assembled by the host from
// a bundle an operator installed, "inline" means "what the host put there".
//
// frame-ancestors 'self' is the counter-directive that X-Frame-Options cannot
// express: only this instance may embed the frame.
const pluginFrameCSP = "default-src 'none'; " +
	"script-src 'unsafe-inline'; " +
	"style-src 'unsafe-inline'; " +
	"img-src data:; " +
	"font-src data:; " +
	"connect-src 'none'; " +
	"frame-ancestors 'self'; " +
	"form-action 'none'; " +
	"base-uri 'none'"

// pluginFrameHeaders is the second securityHeaders profile. It is deliberately
// a whole separate middleware rather than a path check inside securityHeaders:
// a path check is a matching rule, and matching rules get evaded. This one is
// reachable only by being in the route group that runs it.
func pluginFrameHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", pluginFrameCSP)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		// No X-Frame-Options. Framing is the point, and frame-ancestors above
		// is the directive that says who may do it.
		next.ServeHTTP(w, r)
	})
}

// mountPluginFrame registers the framed route group. It is a chi group with
// its own middleware chain, so securityHeaders — and the X-Frame-Options: DENY
// it sets — never runs for it, and cannot be made to run for anything else by
// editing a prefix.
func (a *app) mountPluginFrame(root chi.Router) {
	root.Group(func(g chi.Router) {
		g.Use(pluginFrameHeaders, limitPluginFrames)
		g.Get(pluginFramePrefix+"/{name}/{version}", a.handlePluginFrame)
	})
}

// The budget spans all names and versions so a miss cannot buy another lookup.
func limitPluginFrames(next http.Handler) http.Handler {
	const window = 10 * time.Second
	var mu sync.Mutex
	var reset time.Time
	counts := make(map[string]int)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		key := throttleKey(r)
		mu.Lock()
		now := time.Now()
		if !now.Before(reset) {
			clear(counts)
			reset = now.Add(window)
		}
		if len(counts) >= 4096 && counts[key] == 0 {
			key = "" // New clients share one overflow bucket until the next window.
		}
		if counts[key] >= 120 {
			mu.Unlock()
			w.Header().Set("Retry-After", "10")
			http.Error(w, "too many plugin frame requests", http.StatusTooManyRequests)
			return
		}
		counts[key]++
		mu.Unlock()
		next.ServeHTTP(w, r)
	})
}

// handlePluginFrame serves the sandbox document for one installed plugin's UI.
func (a *app) handlePluginFrame(w http.ResponseWriter, r *http.Request) {
	if a.bundles == nil {
		http.NotFound(w, r)
		return
	}
	name, version := chi.URLParam(r, "name"), chi.URLParam(r, "version")
	ui, err := a.pluginUI(r.Context(), name, version, r.URL.Query().Get("bundle"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	// A plugin's UI changes when its version does, and the version is in the
	// path — but a stale frame is a stale sandbox, so this is not cached.
	w.Header().Set("Cache-Control", "no-store")
	// A full room stands on the page color; every other slot sits inside a host
	// card. The query only picks between these two literals and is never echoed.
	page := "var(--color-surface,#fff)"
	if r.URL.Query().Get("slot") == "room" {
		page = "var(--color-felt,#f3f4f6)"
	}
	fmt.Fprintf(w, pluginFrameDocument, page, escapeForScript(pluginFrameBootstrap), escapeForScript(string(ui)))
}

// pluginUI is a stored bundle's ui.js, else the legacy loose file in the
// plugin directory. Any stored row for the name and version — trusted or not,
// with a ui.js or not — decides; it never falls through to a file.
func (a *app) pluginUI(ctx context.Context, name, version, pin string) ([]byte, error) {
	// The route is public: refuse an unusable name before it reaches the
	// store or a log line.
	if _, err := plugin.LooseBundleStem(name, version); err != nil {
		return nil, err
	}
	stored, err := a.bundles.UIBundle(ctx, name, version, pin)
	if err != nil {
		return nil, err
	}
	if stored != nil {
		if stored.UI == nil {
			return nil, fmt.Errorf("%s %s ships no UI", name, version)
		}
		return stored.UI, nil
	}
	if a.bundles.Dir == "" {
		return nil, fmt.Errorf("no UI for %s %s", name, version)
	}
	// A pinned install only ever runs stored bundles. This route names no
	// org, so a pin on any install of this name refuses the loose file.
	var pinned bool
	if err := a.pool.QueryRow(ctx,
		`select exists (select 1 from plugin_installs where name = $1 and bundle_digest is not null)`,
		name).Scan(&pinned); err != nil {
		return nil, err
	}
	if pinned {
		return nil, fmt.Errorf("%s is pinned to a stored bundle; no loose UI", name)
	}
	ui, err := plugin.DirBundles(a.bundles.Dir).ReadUI(name, version)
	if err == nil {
		a.bundles.WarnLoose(name, version, "ui.js")
	}
	return ui, err
}

// escapeForScript neutralizes the two byte sequences that can end an HTML
// script element from inside it: a script close tag, in any case, and the
// opening of an HTML comment. Both replacements are valid JavaScript wherever
// the original could legally appear — in a string, a regular expression or a
// comment — so this changes no program's meaning.
//
// It matches "</script" and not every "</": a bare "</" is also how a regular
// expression matching "<" ends, and escaping that one turns /</g into an
// unterminated literal.
func escapeForScript(js string) string {
	js = scriptCloseTag.ReplaceAllString(js, `<\/$1`)
	return strings.ReplaceAll(js, "<!--", `<\!--`)
}

var scriptCloseTag = regexp.MustCompile(`(?i)</(script)`)

// pluginFrameDocument is the whole sandbox. It loads nothing: the policy above
// forbids it, so the bridge bootstrap and the plugin's UI are both inlined.
const pluginFrameDocument = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="` + pluginFrameCSP + `">
<title>Plugin</title>
<style>
html,body{margin:0;padding:0;height:100%%;background:%s;color:var(--color-ink,#14171f);
font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;}
</style>
</head><body><div id="root"></div>
<script>%s</script>
<script>%s</script>
</body></html>
`

// pluginFrameBootstrap is the frame's half of the bridge.
//
// Authentication is by channel identity. The frame's origin is the string
// "null" because it is sandboxed without allow-same-origin, and every opaque
// frame reports exactly that — so checking event.origin proves nothing. The
// port is the credential instead: it is transferred once, it is unforgeable,
// it is unicast, and after the handshake the window message listener is
// removed so nothing that arrives by any other route is ever read.
//
// It lives in its own .js file rather than a Go string literal so that it has
// exactly one source of truth that both runners can reach: Go embeds it here,
// and web/src/lib/pluginFrameBootstrap.test.ts reads the same bytes off disk
// and executes them in jsdom. A string literal could only ever be asserted
// about as text, which is how a vacuous test of it got written the first time.
//
//go:embed pluginframe_bootstrap.js
var pluginFrameBootstrap string
