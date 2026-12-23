package api

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// actorOrg is an org with two admins, a member, somebody revoked, and two
// spaces: one with an owner and a member, one with nobody in it.
type actorOrg struct {
	srv                              *httptest.Server
	pool                             *pgxpool.Pool
	id, slug                         string
	actor, other                     *http.Cookie
	actorID, otherID, memberID, gone string
	path, space, emptySpace, ownerID string
}

func newActorOrg(t *testing.T) actorOrg {
	t.Helper()
	ctx := context.Background()
	o := actorOrg{pool: testPool(t)}
	o.srv = testServerWith(t, o.pool, Options{AllowedOrigin: testOrigin})
	o.id = newOrgRow(t, o.pool)
	if err := o.pool.QueryRow(ctx, "select slug from orgs where id = $1", o.id).Scan(&o.slug); err != nil {
		t.Fatal(err)
	}
	o.path = "/api/orgs/" + o.slug
	o.actor, o.actorID = signupWithID(t, o.srv, "Actor")
	o.other, o.otherID = signupWithID(t, o.srv, "Other")
	// Invites need a server with sign-in, and it needs provider identities.
	o.srv = testServerWith(t, o.pool, Options{AllowedOrigin: testOrigin, AuthMode: ModeOIDC})
	for _, id := range []*string{&o.memberID, &o.gone, &o.ownerID} {
		if err := o.pool.QueryRow(ctx, "insert into users (name) values ('Person') returning id").Scan(id); err != nil {
			t.Fatal(err)
		}
	}
	o.space, o.emptySpace = o.slug+"-team", o.slug+"-empty"
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{"insert into org_members (org_id, user_id, role) values ($1, $2, 'admin'), ($1, $3, 'admin'), ($1, $4, 'member'), ($1, $5, 'member')",
			[]any{o.id, o.actorID, o.otherID, o.memberID, o.ownerID}},
		{"update users set issuer = 'https://idp.example.test', subject = id::text where id = any($1)", []any{[]string{o.actorID, o.otherID}}},
		{"update orgs set invites_enroll = true where id = $1", []any{o.id}},
		{"insert into org_invites (org_id, token_hash, created_by) values ($1, $2, $3)", []any{o.id, []byte(o.slug), o.otherID}},
		{"insert into org_members (org_id, user_id, role, revoked_at) values ($1, $2, 'admin', now())", []any{o.id, o.gone}},
		{"insert into spaces (org_id, slug, name, visibility) values ($1, $2, 'Team', 'org'), ($1, $3, 'Empty', 'org')",
			[]any{o.id, o.space, o.emptySpace}},
		{"insert into members (space_id, user_id, role) select id, $2, 'owner' from spaces where org_id = $1 and name = 'Team'", []any{o.id, o.ownerID}},
		{"insert into members (space_id, user_id, role) select id, $2, 'member' from spaces where org_id = $1 and name = 'Team'", []any{o.id, o.memberID}},
	} {
		if _, err := o.pool.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	return o
}

// send makes one request and returns its status and raw body. It takes no
// testing.T, so goroutines may call it.
func (o actorOrg) send(ctx context.Context, method, path, body string, cookie *http.Cookie) (int, string, error) {
	return o.do(ctx, adminWrite{"", method, path, body}, nil, cookie)
}

// do is send with extra headers.
func (o actorOrg) do(ctx context.Context, w adminWrite, header map[string]string, cookie *http.Cookie) (int, string, error) {
	req, err := http.NewRequestWithContext(ctx, w.method, o.srv.URL+o.path+w.path, strings.NewReader(w.body))
	if err != nil {
		return 0, "", err
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range header {
		req.Header.Set(k, v)
	}
	req.AddCookie(cookie)
	resp, err := o.srv.Client().Do(req)
	if err != nil {
		return 0, "", err
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	return resp.StatusCode, string(raw), err
}

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

// state is everything an admin write can change in this org, as text.
func (o actorOrg) state(t *testing.T, q rowQuerier) string {
	t.Helper()
	var s string
	if err := q.QueryRow(context.Background(), `
		select concat_ws(E'\n',
			(select to_jsonb(o)::text from orgs o where id = $1),
			(select string_agg(to_jsonb(m)::text, E'\n' order by user_id) from org_members m where org_id = $1),
			(select string_agg(to_jsonb(sp)::text, E'\n' order by id) from spaces sp where org_id = $1),
			(select string_agg(to_jsonb(m)::text, E'\n' order by m.space_id, m.user_id)
			 from members m join spaces sp on sp.id = m.space_id where sp.org_id = $1),
			(select to_jsonb(i)::text from org_invites i where org_id = $1),
			(select 'audit ' || count(*) from org_audit_log where org_slug = $2))`, o.id, o.slug).Scan(&s); err != nil {
		t.Fatal(err)
	}
	return s
}

type adminWrite struct{ name, method, path, body string }

func (o actorOrg) writes() []adminWrite {
	return []adminWrite{
		{"promote", "POST", "/admin/members/" + o.memberID + "/role", `{"role":"admin"}`},
		{"demote another admin", "POST", "/admin/members/" + o.otherID + "/role", `{"role":"member"}`},
		{"restore", "POST", "/admin/members/" + o.gone + "/restore", ""},
		{"restore self", "POST", "/admin/members/" + o.actorID + "/restore", ""},
		{"revoke another admin", "DELETE", "/admin/members/" + o.otherID, ""},
		{"revoke somebody already revoked", "DELETE", "/admin/members/" + o.gone, ""},
		{"add owner", "POST", "/admin/spaces/" + o.space + "/owners", `{"userId":"` + o.memberID + `"}`},
		{"claim", "POST", "/admin/spaces/" + o.emptySpace + "/claim", ""},
		{"update space", "PATCH", "/admin/spaces/" + o.space, `{"name":"Renamed","visibility":"private","archived":true}`},
		{"update space to what it is", "PATCH", "/admin/spaces/" + o.space, `{"name":"Team"}`},
		{"delete space", "DELETE", "/admin/spaces/" + o.space, ""},
		{"audit retention", "PATCH", "/admin/audit/settings", `{"retentionDays":30}`},
		{"invite switch", "PATCH", "/admin/invites/settings", `{"invitesEnroll":false}`},
		{"create invite", "POST", "/admin/invites/link", "{}"},
		{"revoke invite", "DELETE", "/admin/invites/link", ""},
		{"purge", "DELETE", "", `{"confirm":"` + o.slug + `"}`},
		{"purge without confirmation", "DELETE", "", `{}`},
	}
}

var actorChanges = []struct {
	name, sql string
	status    int
}{
	{"revoked", "update org_members set revoked_at = now() where org_id = $1 and user_id = $2", http.StatusNotFound},
	{"demoted", "update org_members set role = 'member' where org_id = $1 and user_id = $2", http.StatusForbidden},
}

// refusedAfter sends w while the actor's membership change is uncommitted. The
// write has to wait for the change, then answer what a GET of gate answers, and
// leave state as it was.
func (o actorOrg) refusedAfter(t *testing.T, changeSQL string, wantStatus int, w adminWrite, header map[string]string, gate string,
	state func(*testing.T, rowQuerier) string) {
	t.Helper()
	ctx := context.Background()
	tx, err := o.pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "select 1 from orgs where id = $1 for update", o.id); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, changeSQL, o.id, o.actorID); err != nil {
		t.Fatal(err)
	}
	var holder uint32
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&holder); err != nil {
		t.Fatal(err)
	}
	before := state(t, tx)

	reqCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	type answer struct {
		status int
		body   string
		err    error
	}
	done := make(chan answer, 1)
	go func() {
		status, body, err := o.do(reqCtx, w, header, o.actor)
		done <- answer{status, body, err}
	}()
	var got answer
	answered := false
	for deadline := time.Now().Add(5 * time.Second); !answered; {
		var waiting bool
		if err := o.pool.QueryRow(ctx,
			"select exists (select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid)))", holder).Scan(&waiting); err != nil {
			t.Fatal(err)
		}
		if waiting {
			break
		}
		select {
		case got = <-done:
			answered = true
			t.Errorf("answered %d %s without waiting for the actor's membership", got.status, got.body)
		case <-time.After(10 * time.Millisecond):
		}
		if time.Now().After(deadline) {
			t.Fatal("the write neither waited nor answered")
		}
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if !answered {
		got = <-done
	}
	if got.err != nil {
		t.Fatal(got.err)
	}

	gateStatus, gateBody, err := o.send(ctx, "GET", gate, "", o.actor)
	if err != nil {
		t.Fatal(err)
	}
	if gateStatus != wantStatus {
		t.Fatalf("the org gates answered %d %s, want %d", gateStatus, gateBody, wantStatus)
	}
	if got.status != gateStatus || got.body != gateBody {
		t.Errorf("write answered %d %s, want the org gates' %d %s", got.status, got.body, gateStatus, gateBody)
	}
	if after := state(t, o.pool); after != before {
		t.Errorf("the write changed the org\nbefore:\n%s\nafter:\n%s", before, after)
	}
}

// TestAdminWritesReadTheActorsRoleInTheirTransaction checks that
// each custody write reads the actor's membership in its own transaction, and
// that a refusal matches the org gates' answer and changes nothing.
func TestAdminWritesReadTheActorsRoleInTheirTransaction(t *testing.T) {
	ctx := context.Background()
	for _, change := range actorChanges {
		for i, w := range (actorOrg{}).writes() {
			t.Run(change.name+"/"+w.name, func(t *testing.T) {
				o := newActorOrg(t)
				w := o.writes()[i]
				// A third admin, so the last-admin rule refuses nothing here.
				if _, err := o.pool.Exec(ctx,
					"update org_members set role = 'admin' where org_id = $1 and user_id = $2", o.id, o.ownerID); err != nil {
					t.Fatal(err)
				}
				o.refusedAfter(t, change.sql, change.status, w, nil, "/admin/members", o.state)
			})
		}
	}
}

// TestAdminsRevokingEachOtherLeaveOneAdmin: one revoke wins, and the other
// admin gets an outsider's answer, never a deadlock's 500.
func TestAdminsRevokingEachOtherLeaveOneAdmin(t *testing.T) {
	o := newActorOrg(t)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	for range 10 {
		if _, err := o.pool.Exec(ctx,
			"update org_members set revoked_at = null where org_id = $1 and user_id = any($2)", o.id, []string{o.actorID, o.otherID}); err != nil {
			t.Fatal(err)
		}
		var wg sync.WaitGroup
		status := make([]int, 2)
		errs := make([]error, 2)
		for i, r := range []struct {
			as     *http.Cookie
			target string
		}{{o.actor, o.otherID}, {o.other, o.actorID}} {
			wg.Go(func() { status[i], _, errs[i] = o.send(ctx, "DELETE", "/admin/members/"+r.target, "", r.as) })
		}
		wg.Wait()
		if errs[0] != nil || errs[1] != nil {
			t.Fatal(errs)
		}
		if status[0]+status[1] != http.StatusNoContent+http.StatusNotFound {
			t.Fatalf("answers = %v, want one 204 and one 404", status)
		}
		var admins int
		if err := o.pool.QueryRow(ctx,
			"select count(*) from org_members where org_id = $1 and role = 'admin' and revoked_at is null", o.id).Scan(&admins); err != nil {
			t.Fatal(err)
		}
		if admins != 1 {
			t.Fatalf("%d admins remain, want 1", admins)
		}
	}
}

// TestARevokeCompletesUnderSteadyAdminWrites: a revoke takes its turn among
// other admin writes, and none of those writes deadlock.
func TestARevokeCompletesUnderSteadyAdminWrites(t *testing.T) {
	o := newActorOrg(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	stop := make(chan struct{})
	var wg sync.WaitGroup
	for _, w := range []adminWrite{
		{"", "PATCH", "/admin/invites/settings", `{"invitesEnroll":true}`},
		{"", "PATCH", "/admin/invites/settings", `{"invitesEnroll":false}`},
		{"", "POST", "/admin/invites/link", "{}"},
		{"", "DELETE", "/admin/invites/link", ""},
		{"", "PATCH", "/admin/audit/settings", `{"retentionDays":30}`},
		{"", "PATCH", "/admin/audit/settings", `{"retentionDays":90}`},
		{"", "PATCH", "/admin/spaces/" + o.space, `{"archived":true}`},
		{"", "PATCH", "/admin/spaces/" + o.space, `{"archived":false}`},
		{"", "POST", "/admin/spaces/" + o.space + "/owners", `{"userId":"` + o.memberID + `"}`},
		{"", "POST", "/admin/members/" + o.memberID + "/role", `{"role":"admin"}`},
		{"", "POST", "/admin/members/" + o.memberID + "/role", `{"role":"member"}`},
	} {
		wg.Go(func() {
			for {
				select {
				case <-stop:
					return
				default:
				}
				status, body, err := o.send(ctx, w.method, w.path, w.body, o.actor)
				if err != nil {
					return
				}
				if status == http.StatusNotFound {
					return
				}
				// A link asked for while the switch is off is a 409.
				if status >= http.StatusInternalServerError || status == http.StatusForbidden {
					t.Errorf("%s %s = %d %s", w.method, w.path, status, body)
					return
				}
			}
		})
	}
	time.Sleep(200 * time.Millisecond)
	start := time.Now()
	status, body, err := o.send(ctx, "DELETE", "/admin/members/"+o.actorID, "", o.other)
	took := time.Since(start)
	close(stop)
	wg.Wait()
	if err != nil || status != http.StatusNoContent {
		t.Fatalf("revoke = %d %s (%v) after %s, want 204", status, body, err, took)
	}
	t.Logf("the revoke took %s", took)
}
