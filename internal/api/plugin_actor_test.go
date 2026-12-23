package api

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/plugin/bundle"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// pluginActor is an admin of the default org with four installs in it: one
// enabled, one switched off, one with a wider upgrade waiting, and one with
// settings. Every bundle its writes name is already packed.
type pluginActor struct {
	actorOrg
	host                         *plugin.Host
	name                         string
	on, off, pending, settings   string
	revision, settingsRevision   string
	fresh, next, wider, unused   string
	upload, uploaded, unverified string
}

func newPluginActor(t *testing.T) pluginActor {
	t.Helper()
	ctx := context.Background()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	_, stranger, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := plugin.NewCipher("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=")
	if err != nil {
		t.Fatal(err)
	}
	pool := testPool(t)
	bundles := &plugin.BundleStore{Pool: pool, Trusted: []ed25519.PublicKey{pub}}
	plugins := &plugin.Store{Pool: pool, Cipher: cipher}
	o := pluginActor{actorOrg: actorOrg{pool: pool, id: defaultOrgID(t, pool), slug: store.DefaultOrgSlug},
		host: plugin.NewHost(plugins, plugin.HostConfig{}), name: "act" + randomKindSuffix(t)}
	o.host.Bundles = bundles
	o.srv = testServerWith(t, pool, Options{AllowedOrigin: testOrigin, Plugins: plugins, PluginHost: o.host, PluginBundles: bundles})
	o.actor, o.actorID = signupWithID(t, o.srv, "Actor")
	makeOrgAdmin(t, pool, o.actorID)

	pack := func(name, version, caps, extra string, key ed25519.PrivateKey) string {
		data, err := bundle.Pack(map[string][]byte{"plugin.wasm": []byte("\x00asm\x01\x00\x00\x00")},
			fmt.Appendf(nil, `{"manifest":1,"kind":"plugin","name":%q,"version":%q,"capabilities":[%s]%s}`, name, version, caps, extra), key)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	stored := func(name, version, caps, extra string) (plugin.BundleRef, string) {
		b, err := bundles.Insert(ctx, []byte(pack(name, version, caps, extra, priv)), nil)
		if err != nil {
			t.Fatal(err)
		}
		return plugin.BundleRef{Digest: b.Digest, KeyID: b.KeyID}, fmt.Sprintf(`"digest":%q,"key_id":%q`, b.Digest, b.KeyID)
	}
	const log, kv = `{"capability":"log"}`, `{"capability":"kv","scope":"board"}`
	installed := func(name, extra string, grants ...plugin.Grant) (string, plugin.BundleRef) {
		ref, _ := stored(name, "1.0.0", log, extra)
		in, err := plugins.Install(ctx, plugin.InstallRequest{OrgID: o.id, Name: name, Version: "1.0.0",
			Grants: append(grants, plugin.Grant{Capability: "log"}), QuotaBytes: 1 << 20, Bundle: &ref,
			Kinds: []plugin.KindDef{{Kind: name, Display: "Ceremony"}}})
		if err != nil {
			t.Fatal(err)
		}
		return in.ID, ref
	}
	o.on, _ = installed(o.name+"on", "")
	_, o.next = stored(o.name+"on", "1.1.0", log, "")
	_, o.wider = stored(o.name+"on", "1.2.0", log+","+kv, "")
	o.off, _ = installed(o.name+"off", "")
	if err := plugins.SetEnabled(ctx, o.off, false); err != nil {
		t.Fatal(err)
	}
	o.pending, _ = installed(o.name+"pending", "")
	ref, _ := stored(o.name+"pending", "1.1.0", log+","+kv, "")
	if err := plugins.UpgradeTo(ctx, o.pending, "1.1.0",
		[]plugin.Grant{{Capability: "log"}, {Capability: "kv", Scope: "board"}}, nil, &ref); err != plugin.ErrUpgradePending {
		t.Fatalf("staging an upgrade: %v", err)
	}
	state, err := plugins.State(ctx, o.pending)
	if err != nil {
		t.Fatal(err)
	}
	waiting, _, err := plugins.Pending(ctx, o.pending)
	if err != nil {
		t.Fatal(err)
	}
	o.revision = approvalRevision(state, waiting)
	var settingsRef plugin.BundleRef
	o.settings, settingsRef = installed(o.name+"settings", `,"settings":`+settingsSchemaV1, plugin.Grant{Capability: "secrets", Scope: "token"})
	o.settingsRevision = settingsRef.String()
	_, o.fresh = stored(o.name+"fresh", "1.0.0", log, "")
	_, o.unused = stored(o.name+"unused", "1.0.0", log, "")
	o.upload = pack(o.name+"upload", "1.0.0", log, "", priv)
	o.uploaded = pack(o.name+"unused", "1.0.0", log, "", priv)
	o.unverified = pack(o.name+"unverified", "1.0.0", log, "", stranger)
	return o
}

// extraPluginWrites is what a build tag adds to the table.
var extraPluginWrites []func(pluginActor) pluginWrite

type pluginWrite struct {
	adminWrite
	header map[string]string
	ok     int // the answer an admin gets
}

func (o pluginActor) writes() []pluginWrite {
	admin, catalog := pluginsPath, "/api/catalog/bundles"
	raw := map[string]string{"Content-Type": bundleContentType}
	out := []pluginWrite{
		{adminWrite{"install", "POST", admin, `{"grantsAccepted":true,` + o.fresh + `}`}, nil, 201},
		{adminWrite{"upgrade", "POST", admin, `{"grantsAccepted":true,` + o.next + `}`}, nil, 200},
		{adminWrite{"request a wider upgrade", "POST", admin, `{"grantsAccepted":true,` + o.wider + `}`}, nil, 202},
		{adminWrite{"approve", "POST", admin + "/" + o.pending + "/upgrade", `{"approve":true,"revision":"` + o.revision + `"}`}, nil, 200},
		{adminWrite{"rollback", "POST", admin + "/" + o.on + "/rollback", `{` + o.next + `}`}, nil, 200},
		{adminWrite{"request a wider rollback", "POST", admin + "/" + o.on + "/rollback", `{` + o.wider + `}`}, nil, 202},
		{adminWrite{"enable", "POST", admin + "/" + o.off + "/enabled", `{"enabled":true}`}, nil, 200},
		{adminWrite{"disable", "POST", admin + "/" + o.on + "/enabled", `{"enabled":false}`}, nil, 200},
		{adminWrite{"settings", "PUT", admin + "/" + o.settings + "/settings", `{"mode":"fast","token":"` + secretValue + `"}`},
			map[string]string{"Plugin-Revision": o.settingsRevision}, 200},
		{adminWrite{"uninstall", "DELETE", admin + "/" + o.on, ""}, nil, 204},
		{adminWrite{"theme install", "POST", admin + "/themes", `{"name":"x","version":"1.0.0"}`}, nil, 204},
		{adminWrite{"theme reset", "DELETE", admin + "/themes", ""}, nil, 204},
		{adminWrite{"catalog upload", "POST", catalog, o.upload}, raw, 201},
		{adminWrite{"catalog upload of a stored bundle", "POST", catalog, o.uploaded}, raw, 200},
		{adminWrite{"catalog upload of an unverified bundle", "POST", catalog, o.unverified}, raw, 422},
		{adminWrite{"catalog remove", "DELETE", catalog, `{` + o.unused + `}`}, nil, 204},
	}
	for _, extra := range extraPluginWrites {
		out = append(out, extra(o))
	}
	return out
}

// state is everything these writes can change, the host's modules and session
// kinds included.
func (o pluginActor) state(t *testing.T, q rowQuerier) string {
	t.Helper()
	var s string
	if err := q.QueryRow(context.Background(), `
		with i as (select * from plugin_installs where org_id = $1 and name like $2 || '%')
		select concat_ws(E'\n',
			(select string_agg(to_jsonb(i)::text, E'\n' order by id) from i),
			(select string_agg(to_jsonb(g)::text, E'\n' order by g::text) from plugin_grants g where install_id in (select id from i)),
			(select string_agg(to_jsonb(g)::text, E'\n' order by g::text) from plugin_pending_grants g where install_id in (select id from i)),
			(select string_agg(to_jsonb(h)::text, E'\n' order by h::text) from plugin_install_history h where install_id in (select id from i)),
			(select 'secrets ' || count(*) from plugin_secrets where install_id in (select id from i)),
			(select string_agg(to_jsonb(k)::text, E'\n' order by kind) from session_kinds k where org_id = $1 and provider like $2 || '%'),
			(select string_agg(concat_ws(' ', digest, key_id, name, version, removed_at), E'\n' order by digest)
			 from plugin_bundles where name like $2 || '%'),
			(select 'audit ' || count(*) from org_audit_log where org_slug = $3))`, o.id, o.name, o.slug).Scan(&s); err != nil {
		t.Fatal(err)
	}
	reg := o.host.Kinds.(*session.Registry)
	return fmt.Sprintf("%s\nmodules %d on %t off %t", s, o.host.CachedModules(), reg.Known(o.name+"on"), reg.Known(o.name+"off"))
}

// TestPluginWritesReadTheActorsRoleInTheirTransaction holds the plugin and
// catalog writes to the rule TestAdminWritesReadTheActorsRoleInTheirTransaction
// holds custody to. A catalog write answers its own gate, which gives one 403
// to everybody who is not an admin of the default org.
func TestPluginWritesReadTheActorsRoleInTheirTransaction(t *testing.T) {
	for i, w := range newPluginActor(t).writes() {
		t.Run("admin/"+w.name, func(t *testing.T) {
			o := newPluginActor(t)
			before := o.state(t, o.pool)
			status, body, err := o.do(t.Context(), o.writes()[i].adminWrite, o.writes()[i].header, o.actor)
			if err != nil || status != w.ok {
				t.Fatalf("answered %d %s (%v), want %d", status, body, err, w.ok)
			}
			if w.ok != http.StatusOK || !strings.HasPrefix(w.name, "catalog") {
				if o.state(t, o.pool) == before {
					t.Fatal("the write changed nothing the table watches")
				}
			}
		})
		for _, change := range actorChanges {
			t.Run(change.name+"/"+w.name, func(t *testing.T) {
				o := newPluginActor(t)
				gate, want := pluginsPath, change.status
				if strings.HasPrefix(w.name, "catalog") {
					gate, want = "/api/catalog/loaded", http.StatusForbidden
				}
				o.refusedAfter(t, change.sql, want, o.writes()[i].adminWrite, o.writes()[i].header, gate, o.state)
			})
		}
	}
}
