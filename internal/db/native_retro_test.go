package db

import (
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

func TestNativeRetroPreservesLegacyRoomsAcrossRestore(t *testing.T) {
	for _, owner := range []string{"default", "other"} {
		t.Run(owner, func(t *testing.T) {
			ctx := t.Context()
			old := upTo(t, 75)
			source := scratchPool(t)
			if err := Migrate(ctx, source, quietLogger(), old); err != nil {
				t.Fatal(err)
			}
			// Only one org can own the legacy kind, even with two installs.
			if _, err := source.Exec(ctx, `
				insert into orgs(slug,name,claim_value) values ('other','Other','other');
				insert into users(name) values ('Facilitator');
				insert into spaces(org_id,slug,name,creator_id)
					select o.id,'shared','Shared',u.id from orgs o cross join users u;
				insert into plugin_bundles(digest,key_id,name,version,archive,manifest,wasm)
					values ('old','alice','retrospective','0.4.0','old','{}','a'),
					       ('new','bob','retrospective','0.5.0','new','{}','b');
				insert into plugin_installs(org_id,name,version,enabled,kv_quota_bytes,bundle_digest,bundle_key_id)
					select o.id,b.name,b.version,o.slug='default',1048576,b.digest,b.key_id
					from orgs o join plugin_bundles b on (o.slug='default')=(b.digest='new');
				insert into plugin_install_history(install_id,digest,key_id)
					select id,bundle_digest,bundle_key_id from plugin_installs;
				insert into plugin_install_history(install_id,digest,key_id)
					select id,'old','alice' from plugin_installs where enabled;
				insert into plugin_grants(install_id,capability,scope) select id,'kv','board' from plugin_installs;
			`); err != nil {
				t.Fatal(err)
			}
			if _, err := source.Exec(ctx, `insert into session_kinds(kind,provider,display,org_id)
				select 'retrospective','retrospective','Retrospective',id from orgs where slug=$1`, owner); err != nil {
				t.Fatal(err)
			}
			if _, err := source.Exec(ctx, `
				insert into sessions(space_id,kind,title,facilitator_id,ended_at)
					select s.id,k.kind,'Legacy',s.creator_id,now() from spaces s join session_kinds k using(org_id);
				insert into session_links(session_id,created_by,token_hash,expires_at)
					select id,facilitator_id,'token',now()+interval '1 day' from sessions;
				insert into plugin_kv(install_id,key,value,size_bytes)
					select i.id,'board'||chr(31)||s.id,board,octet_length(board)
					from sessions s join spaces p on p.id=s.space_id join plugin_installs i on i.org_id=p.org_id
					cross join (select '{"columns":[{"cards":["private"]}],"votes":[1]}'::bytea as board) data;
			`); err != nil {
				t.Fatal(err)
			}
			snapshot := func(pool *pgxpool.Pool) string {
				t.Helper()
				var data string
				if err := pool.QueryRow(ctx, `select jsonb_build_array(
					(select jsonb_agg(jsonb_build_array(digest,key_id,name,version,archive,manifest,wasm)
						order by digest,key_id) from plugin_bundles),
					(select jsonb_agg(i order by id) from plugin_installs i),
					(select jsonb_agg(h order by install_id,digest) from plugin_install_history h),
					(select jsonb_agg(g order by install_id) from plugin_grants g),
					(select jsonb_agg(k) from plugin_kv k),
					(select jsonb_agg(l) from session_links l),
					(select jsonb_agg(s) from sessions s where kind='retrospective'),
					(select to_jsonb(k)-'icon_png' from session_kinds k where kind='retrospective')
				)::text`).Scan(&data); err != nil {
					t.Fatal(err)
				}
				return data
			}
			want := snapshot(source)
			var seeded bool
			if err := source.QueryRow(ctx, `select
				(select count(*) from plugin_installs)=2 and
				(select count(*) from plugin_install_history)=3 and
				(select count(*) from plugin_grants)=2 and
				exists (select 1 from session_links l join sessions s on l.session_id=s.id
					join spaces p on p.id=s.space_id join orgs o on o.id=p.org_id
					join plugin_installs i on i.org_id=o.id
					join plugin_kv k on k.install_id=i.id and k.key='board'||chr(31)||s.id
					where o.slug=$1 and s.kind='retrospective' and s.ended_at is not null
						and i.enabled=(o.slug='default') and k.value is not null)`, owner).Scan(&seeded); err != nil || !seeded {
				t.Fatalf("incomplete legacy fixture: %v", err)
			}
			backup := source.Config().ConnConfig.Database
			source.Close()
			// Restore a second copy from the pre-upgrade snapshot for rollback.
			for _, phase := range []string{"upgrade", "restore"} {
				pool := scratchDatabase(t, backup)
				if err := Migrate(ctx, pool, quietLogger(), old); err != nil || snapshot(pool) != want {
					t.Fatalf("%s: legacy snapshot mismatch or migration error: %v", phase, err)
				}
				for range 2 {
					if err := Migrate(ctx, pool, quietLogger(), MigrationsFS); err != nil {
						t.Fatal(err)
					}
					if snapshot(pool) != want {
						t.Fatalf("%s changed legacy data", phase)
					}
				}
				if err := Migrate(ctx, pool, quietLogger(), old); err == nil || !strings.Contains(err.Error(), "newer than this image") {
					t.Fatalf("old image did not refuse upgraded database: %v", err)
				}
				tag, err := pool.Exec(ctx, `with rooms as (
					insert into sessions(space_id,kind,title,facilitator_id)
					select s.id,k.kind,'Native',s.creator_id from spaces s cross join session_kinds k
					where k.kind='core.retro' and k.org_id is null and k.provider='core' returning id)
					insert into retro_boards(session_id,document) select id,'{"native":true}' from rooms`)
				if err != nil || tag.RowsAffected() != 2 || snapshot(pool) != want {
					t.Fatalf("%s: native and legacy coexistence failed: %v", phase, err)
				}
			}
		})
	}
}

func TestNativeRetroRejectsOccupiedKind(t *testing.T) {
	ctx := t.Context()
	pool := scratchPool(t)
	if err := Migrate(ctx, pool, quietLogger(), upTo(t, 75)); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, `insert into session_kinds(kind,provider,display,org_id)
		select 'core.retro','another-provider','Other',id from orgs where slug='default'`); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := Migrate(ctx, pool, quietLogger(), MigrationsFS); err == nil || !strings.Contains(err.Error(), "0076") {
			t.Fatalf("expected conflict at native Retro migration, got %v", err)
		}
		var intact bool
		if err := pool.QueryRow(ctx, `select exists(
			select 1 from session_kinds k join orgs o on o.id=k.org_id
			where k.kind='core.retro' and k.provider='another-provider' and o.slug='default')
			and to_regclass('retro_boards') is null and (select max(version) from migrations)=75`).Scan(&intact); err != nil || !intact {
			t.Fatalf("conflict changed provider or schema: %v", err)
		}
	}
}
