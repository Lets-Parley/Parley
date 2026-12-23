package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/session"
)

// A plugin lifecycle change reaches every replica without a restart. The
// second replica boots before the install exists, so the only way it can learn
// of the ceremony is the notification — and the disable is the one the
// circuit breaker makes, through Host.Disable, on whichever pod the failing
// calls landed.
func TestPluginKindsReachEveryReplicaWithoutARestart(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	storeB := &plugin.Store{Pool: pool}
	hostB := plugin.NewHost(storeB, plugin.HostConfig{})
	srvB := testServerWith(t, pool, Options{AllowedOrigin: testOrigin, Plugins: storeB, PluginHost: hostB})
	waitListening(t, srvB)
	// Boot and the listener's connect-time pass: once both are done, only the
	// notification can deliver what A does next.
	eventually(t, 5*time.Second, "the second replica's connect-time reconcile", func() bool {
		return hostB.Reconciles() >= 2
	})

	storeA := &plugin.Store{Pool: pool}
	hostA := plugin.NewHost(storeA, plugin.HostConfig{})
	testServerWith(t, pool, Options{AllowedOrigin: testOrigin, Plugins: storeA, PluginHost: hostA})
	orgID := defaultOrg(t, pool)
	kind := "retro" + randomKindSuffix(t)
	in := installIn(t, storeA, orgID, plugin.KindDef{Kind: kind, Display: "Retrospective"})

	regB := hostB.Kinds.(*session.Registry)
	eventually(t, 5*time.Second, "the install to reach the second replica", func() bool {
		return regB.KnownInOrg(orgID, kind)
	})
	fac := signup(t, srvB, "Fay")
	_, sp := createSpace(t, srvB, "Replica Room", fac)
	if resp, body := createSession(t, srvB, sp["slug"].(string), kind, "Retro", fac); resp.StatusCode != http.StatusCreated {
		t.Fatalf("creating the ceremony through the second replica: %d %v", resp.StatusCode, body)
	}

	if err := hostA.Disable(ctx, in.ID, "it degraded 3 times and the host gave up on it"); err != nil {
		t.Fatal(err)
	}
	eventually(t, 5*time.Second, "the disable to reach the second replica", func() bool {
		return !regB.Known(kind)
	})
	// Enable compiles before it commits, so hostA needs a module it can load.
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, in.Name+"-"+in.Version+".wasm"), []byte("\x00asm\x01\x00\x00\x00"), 0o600); err != nil {
		t.Fatal(err)
	}
	hostA.Bundles = plugin.DirBundles(dir)
	byNobody := func(context.Context, pgx.Tx) error { return nil }
	if err := hostA.Enable(ctx, storeA.InOrg(orgID, byNobody), in.ID); err != nil {
		t.Fatal(err)
	}
	eventually(t, 5*time.Second, "the re-enable to reach the second replica", func() bool {
		return regB.KnownInOrg(orgID, kind)
	})
}

// Installing is a lifecycle write like any other: the ceremony is creatable
// on the replica that served it the moment the install returns.
func TestAnInstalledCeremonyIsCreatableWithoutARestart(t *testing.T) {
	srv, pool, plugins, _ := hostServer(t)
	// The listener reconciles once when it subscribes. Let that pass first,
	// or it — not the install — could be what offers the kind.
	waitListening(t, srv)
	time.Sleep(300 * time.Millisecond)
	kind := "retro" + randomKindSuffix(t)
	installIn(t, plugins, defaultOrg(t, pool), plugin.KindDef{Kind: kind, Display: "Retrospective"})
	fac := signup(t, srv, "Fay")
	_, sp := createSpace(t, srv, "Fresh Install Room", fac)
	if resp, body := createSession(t, srv, sp["slug"].(string), kind, "Retro", fac); resp.StatusCode != http.StatusCreated {
		t.Fatalf("creating a just-installed ceremony: %d %v", resp.StatusCode, body)
	}
}

func waitListening(t *testing.T, srv *httptest.Server) {
	t.Helper()
	eventually(t, 5*time.Second, "the replica to listen", func() bool {
		resp, err := http.Get(srv.URL + "/readyz")
		if err != nil {
			return false
		}
		resp.Body.Close()
		return resp.StatusCode == http.StatusOK
	})
}

// A reconcile that fails on this replica is retried here: the replica ignores
// its own notification, so no other path would ever pick the change up.
func TestAFailedReconcileIsRetried(t *testing.T) {
	srv, pool, plugins, host := hostServer(t)
	waitListening(t, srv)
	ctx := context.Background()
	kind := "retro" + randomKindSuffix(t)
	in := installCeremony(t, plugins, defaultOrg(t, pool), newPluginName(t), kind,
		plugin.Grant{Capability: plugin.CapabilityLog})
	if got := offeredPluginGrants(t, host, kind); got != "log" {
		t.Fatalf("before: %q", got)
	}
	// Unreadable, and changed behind the reconcile's back.
	if _, err := pool.Exec(ctx, `update session_kinds set actions = '{"x":1}' where kind = $1`, kind); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `insert into plugin_grants (install_id, capability, scope) values ($1, 'session:read', '')`, in.ID); err != nil {
		t.Fatal(err)
	}
	// Any lifecycle write reconciles, and this one fails on the unreadable row:
	// once locally, then once more in the worker it queued. Wait for both, so
	// no request is left pending and only the capped retry can recover.
	before := host.Reconciles()
	installIn(t, plugins, defaultOrg(t, pool), plugin.KindDef{Kind: "other" + randomKindSuffix(t), Display: "Other"})
	eventually(t, 5*time.Second, "the queued reconcile to have failed too", func() bool {
		return host.Reconciles() >= before+2
	})
	if got := offeredPluginGrants(t, host, kind); got != "log" {
		t.Fatalf("the failed reconcile changed the kind: %q", got)
	}
	// The row becomes readable with no further change or notification.
	if _, err := pool.Exec(ctx, `update session_kinds set actions = '[]' where kind = $1`, kind); err != nil {
		t.Fatal(err)
	}
	eventually(t, 5*time.Second, "the failed reconcile to be retried", func() bool {
		return offeredPluginGrants(t, host, kind) == "log,session:read"
	})
}
