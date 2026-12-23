package plugin

import (
	"context"
	"crypto/ed25519"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// TestAdminWritesRunTheActorCheckFirst: a refused actor, and an Admin made
// without one, change nothing through any write that takes an actor.
func TestAdminWritesRunTheActorCheckFirst(t *testing.T) {
	ctx := context.Background()
	store := &Store{Pool: testPool(t)}
	refused := errors.New("refused")
	for _, c := range []struct {
		name  string
		actor TxHook
		want  error
	}{
		{"refused", func(context.Context, pgx.Tx) error { return refused }, refused},
		{"missing", nil, errNoActor},
	} {
		in := install(t, store)
		adm := store.InOrg(in.OrgID, c.actor)
		before, err := adm.State(ctx, in.ID)
		if err != nil {
			t.Fatal(err)
		}
		h := NewHost(store, HostConfig{})
		h.Log = quietLogger()
		h.Bundles = bundles{in.Name + "@" + in.Version: guestNoop()}
		_, installErr := adm.Install(ctx, InstallRequest{Name: in.Name + "-2", Version: "1.0.0", QuotaBytes: 1})
		_, _, addErr := (&BundleStore{Pool: store.Pool, AllowUnsigned: true}).Add(ctx, c.actor,
			packed(t, in.Name+"-2", guestNoop(), ed25519.PrivateKey(nil)), nil)
		for name, err := range map[string]error{
			"install":      installErr,
			"upgrade":      adm.Upgrade(ctx, in.ID, "9.0.0", before.Grants, nil),
			"approve":      adm.ApproveUpgrade(ctx, before),
			"disable":      adm.SetEnabled(ctx, in.ID, false),
			"host enable":  h.Enable(ctx, adm, in.ID),
			"host disable": h.DisableAs(ctx, adm, in.ID, "switched off"),
			"settings":     adm.SaveSettings(ctx, in.ID, "", nil, nil),
			"uninstall":    adm.Uninstall(ctx, in.ID, nil),
			"bundle":       addErr,
		} {
			if !errors.Is(err, c.want) {
				t.Errorf("%s with a %s actor = %v, want %v", name, c.name, err, c.want)
			}
		}
		if h.CachedModules() != 0 {
			t.Errorf("a %s actor's enable left a module resident", c.name)
		}
		after, err := adm.State(ctx, in.ID)
		if err != nil || after.rowVersion != before.rowVersion {
			t.Errorf("a %s actor changed the install (%v)", c.name, err)
		}
		if n := count(t, store.Pool, in.Name+"-2"); n != 0 {
			t.Errorf("a %s actor left %d rows behind", c.name, n)
		}
	}
}

func count(t *testing.T, pool *pgxpool.Pool, name string) (n int) {
	t.Helper()
	if err := pool.QueryRow(context.Background(), `select (select count(*) from plugin_installs where name = $1)
		+ (select count(*) from plugin_bundles where name = $1)`, name).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
