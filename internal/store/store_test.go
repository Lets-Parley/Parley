package store

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/dbtest"

	"github.com/lets-parley/parley/internal/db"
)

// testPool hands back a migrated pool, or skips when no database is
// configured. Migrate is idempotent, so calling it here costs nothing on a
// database another package already prepared.
func testPool(t *testing.T) *pgxpool.Pool {
	t.Helper()
	dsn := dbtest.DSN(t)
	pool, err := pgxpool.New(context.Background(), dsn)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(context.Background(), pool, slog.New(slog.NewTextHandler(os.Stderr, nil)), db.MigrationsFS); err != nil {
		t.Fatal(err)
	}
	return pool
}

// newUser creates a user plus a fresh session token and returns both.
func newUser(t *testing.T, pool *pgxpool.Pool, name string) (User, string) {
	t.Helper()
	plain, hash := NewToken()
	u, err := (&Users{Pool: pool}).Create(context.Background(), name, hash)
	if err != nil {
		t.Fatal(err)
	}
	return u, plain
}

// newSpace creates a space with a slug unique to the calling test. Spaces.Create
// enrols the creator, so the space comes back with one member already on the
// roster; newSpaceWithCreator is for tests that need to name them.
func newSpace(t *testing.T, pool *pgxpool.Pool) Space {
	t.Helper()
	sp, _ := newSpaceWithCreator(t, pool)
	return sp
}

func newSpaceWithCreator(t *testing.T, pool *pgxpool.Pool) (Space, User) {
	t.Helper()
	// The slug column caps at 64 characters, so the readable prefix is bounded
	// to leave room for the suffix: a long test name must not fail as an
	// opaque constraint violation.
	prefix := Slugify(t.Name())
	if len(prefix) > 40 {
		prefix = strings.Trim(prefix[:40], "-")
	}
	slug := prefix + "-" + randSuffix(t)
	creator, _ := newUser(t, pool, "Creator "+randSuffix(t))
	sp, err := (&Spaces{Pool: pool}).Create(context.Background(), defaultOrgID(t, pool), t.Name(), slug, "", creator.ID, VisibilityOrg, 50)
	if err != nil {
		t.Fatal(err)
	}
	return sp, creator
}

// defaultOrgID resolves the org the migration puts every existing space in,
// which is still the only org an instance has.
func defaultOrgID(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	org, err := (&Orgs{Pool: pool}).Default(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return org.ID
}

// randSuffix keeps slugs unique across reruns against the same database.
func randSuffix(t *testing.T) string {
	t.Helper()
	s, _ := NewToken()
	return Slugify(s[:10])
}

func TestSlugify(t *testing.T) {
	for _, tc := range []struct{ in, want string }{
		{"Platform Team", "platform-team"},
		{"  Spaced  Out  ", "spaced-out"},
		{"UPPER", "upper"},
		{"a/b?c", "a-b-c"},
		{"---leading and trailing---", "leading-and-trailing"},
		{"emoji 🚀 team", "emoji-team"},
		{"!!!", ""},
		{"", ""},
	} {
		if got := Slugify(tc.in); got != tc.want {
			t.Errorf("Slugify(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestSlugifyTruncatesWithoutTrailingDash(t *testing.T) {
	// 63 characters then a separator: the 64-character cut lands exactly on
	// the dash, which must be trimmed rather than stored. The slug CHECK
	// constraint requires an alphanumeric at both ends, so leaving it there
	// turns a long space name into a constraint violation on insert.
	got := Slugify(strings.Repeat("a", 63) + " tail")
	if want := strings.Repeat("a", 63); got != want {
		t.Fatalf("Slugify = %q, want %q", got, want)
	}
}

func TestAvatarHueIsStableAndInRange(t *testing.T) {
	const id = "4f1b6b6e-0000-4000-8000-000000000000"
	first := AvatarHue(id)
	if first != AvatarHue(id) {
		t.Fatal("AvatarHue is not stable for the same id")
	}
	for _, u := range []string{id, "", "another-id", "🙂"} {
		if h := AvatarHue(u); h < 0 || h > 359 {
			t.Errorf("AvatarHue(%q) = %d, want 0..359", u, h)
		}
	}
}

func TestTokenRoundTrip(t *testing.T) {
	plain, hash := NewToken()
	got, err := HashToken(plain)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(hash) {
		t.Fatal("HashToken(plain) does not match the hash NewToken returned")
	}
	if len(hash) != 32 {
		t.Fatalf("hash is %d bytes, want 32", len(hash))
	}

	other, _ := NewToken()
	if other == plain {
		t.Fatal("NewToken returned the same token twice")
	}
	if _, err := HashToken("not base64!!"); err == nil {
		t.Fatal("HashToken accepted a malformed token")
	}
}

func TestByTokenResolvesAndRejects(t *testing.T) {
	pool := testPool(t)
	users := &Users{Pool: pool}
	ctx := context.Background()

	u, plain := newUser(t, pool, "Dana")
	hash, _ := HashToken(plain)

	got, err := users.ByToken(ctx, hash)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != u.ID || got.Name != "Dana" {
		t.Fatalf("ByToken = %+v, want %+v", got, u)
	}
	if got.Issuer != "" {
		t.Fatalf("anonymous user has issuer %q, want empty", got.Issuer)
	}

	if _, err := users.ByToken(ctx, []byte("thirty-two-bytes-of-wrong-hash!!")); err != ErrNoUser {
		t.Fatalf("unknown token: got %v, want ErrNoUser", err)
	}
}

func TestByTokenReturnsTheFederatedSubject(t *testing.T) {
	pool := testPool(t)
	users := &Users{Pool: pool}
	ctx := context.Background()

	_, hash := NewToken()
	if _, err := users.UpsertFederated(ctx, "https://idp.example/"+randSuffix(t), "idp-sub", "Dana", hash); err != nil {
		t.Fatal(err)
	}
	got, err := users.ByToken(ctx, hash)
	if err != nil {
		t.Fatal(err)
	}
	if got.Subject != "idp-sub" {
		t.Fatalf("Subject = %q, want idp-sub", got.Subject)
	}
}

func TestByTokenRefusesIdleExpiredToken(t *testing.T) {
	pool := testPool(t)
	users := &Users{Pool: pool}
	ctx := context.Background()

	_, plain := newUser(t, pool, "Idle")
	hash, _ := HashToken(plain)

	// Backdate past the idle window. This is the only way to exercise the
	// expiry clause without waiting 90 days.
	if _, err := pool.Exec(ctx,
		"update session_tokens set last_used_at = now() - interval '91 days' where token_hash = $1",
		hash); err != nil {
		t.Fatal(err)
	}
	if _, err := users.ByToken(ctx, hash); err != ErrNoUser {
		t.Fatalf("expired token: got %v, want ErrNoUser", err)
	}
}

func TestRenameRotatesTheToken(t *testing.T) {
	pool := testPool(t)
	users := &Users{Pool: pool}
	ctx := context.Background()

	u, oldPlain := newUser(t, pool, "Before")
	oldHash, _ := HashToken(oldPlain)
	newPlain, newHash := NewToken()

	renamed, err := users.Rename(ctx, u.ID, "After", oldHash, newHash)
	if err != nil {
		t.Fatal(err)
	}
	if renamed.Name != "After" {
		t.Fatalf("name = %q, want After", renamed.Name)
	}
	if _, err := users.ByToken(ctx, oldHash); err != ErrNoUser {
		t.Fatalf("old token still works: %v", err)
	}
	h, _ := HashToken(newPlain)
	got, err := users.ByToken(ctx, h)
	if err != nil {
		t.Fatal(err)
	}
	if got.ID != u.ID || got.Name != "After" {
		t.Fatalf("new token resolved to %+v, want %s/After", got, u.ID)
	}
}

func TestUpsertFederatedIsOneUserPerSubject(t *testing.T) {
	pool := testPool(t)
	users := &Users{Pool: pool}
	ctx := context.Background()

	issuer := "https://idp.example/" + randSuffix(t)
	_, h1 := NewToken()
	first, err := users.UpsertFederated(ctx, issuer, "sub-1", "Marcus O", h1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := users.SetSettings(ctx, first.ID, new(true), nil); err != nil {
		t.Fatal(err)
	}

	// Same subject, new name: the same user, renamed from the provider.
	_, h2 := NewToken()
	second, err := users.UpsertFederated(ctx, issuer, "sub-1", "Marcus Okonjo", h2)
	if err != nil {
		t.Fatal(err)
	}
	if second.ID != first.ID {
		t.Fatalf("second sign-in created a new user %s (first %s)", second.ID, first.ID)
	}
	if second.Name != "Marcus Okonjo" {
		t.Fatalf("name = %q, want the refreshed name from the provider", second.Name)
	}
	if !second.NotificationSounds {
		t.Fatal("a subsequent federated sign-in reset notification sounds")
	}

	// Both tokens are live: signing in on a second device must not evict the first.
	for i, h := range [][]byte{h1, h2} {
		u, err := users.ByToken(ctx, h)
		if err != nil {
			t.Fatalf("token %d: %v", i, err)
		}
		if u.Issuer != issuer {
			t.Fatalf("token %d: issuer = %q, want %q", i, u.Issuer, issuer)
		}
	}

	// A different subject at the same issuer is a different person.
	_, h3 := NewToken()
	other, err := users.UpsertFederated(ctx, issuer, "sub-2", "Priya Raman", h3)
	if err != nil {
		t.Fatal(err)
	}
	if other.ID == first.ID {
		t.Fatal("a different subject collapsed onto the same user")
	}
}

func TestSpaceCreateRejectsDuplicateSlug(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	ctx := context.Background()

	sp := newSpace(t, pool)
	creator, _ := newUser(t, pool, "Duplicate Slug Creator")
	if _, err := spaces.Create(ctx, defaultOrgID(t, pool), "Other name", sp.Slug, "", creator.ID, VisibilityOrg, 50); err != ErrSlugTaken {
		t.Fatalf("duplicate slug: got %v, want ErrSlugTaken", err)
	}
	if _, err := spaces.BySlug(ctx, defaultOrgID(t, pool), "no-such-space-"+randSuffix(t)); err != ErrNoSpace {
		t.Fatalf("missing slug: got %v, want ErrNoSpace", err)
	}
}

func TestJoinIsIdempotent(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	ctx := context.Background()

	sp, creator := newSpaceWithCreator(t, pool)
	u, _ := newUser(t, pool, "Nina Kowalski")

	if ok, err := spaces.IsMember(ctx, sp.ID, creator.ID); err != nil || !ok {
		t.Fatalf("IsMember(creator) = %v, %v; want true, nil — Create enrols the creator", ok, err)
	}
	if ok, err := spaces.IsMember(ctx, sp.ID, u.ID); err != nil || ok {
		t.Fatalf("IsMember before join = %v, %v; want false, nil", ok, err)
	}
	for i := 0; i < 3; i++ {
		if err := spaces.Join(ctx, sp.ID, u.ID); err != nil {
			t.Fatalf("join %d: %v", i, err)
		}
	}
	if ok, err := spaces.IsMember(ctx, sp.ID, u.ID); err != nil || !ok {
		t.Fatalf("IsMember after join = %v, %v; want true, nil", ok, err)
	}
	roster, err := spaces.Roster(ctx, sp.ID)
	if err != nil {
		t.Fatal(err)
	}
	// The creator plus the one joiner: three joins must still add exactly one.
	if len(roster) != 2 {
		t.Fatalf("roster has %d entries after three joins, want 2 (creator + joiner)", len(roster))
	}
}

func TestRosterIsOrderedByName(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	ctx := context.Background()

	sp, creator := newSpaceWithCreator(t, pool)
	// Joined out of order on purpose: the roster is what the standup speaking
	// order is built from, so the sort must come from the query, not insertion.
	for _, name := range []string{"Tomas Herrera", "Ben Alvarez", "Priya Raman"} {
		u, _ := newUser(t, pool, name)
		if err := spaces.Join(ctx, sp.ID, u.ID); err != nil {
			t.Fatal(err)
		}
	}
	roster, err := spaces.Roster(ctx, sp.ID)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, m := range roster {
		got = append(got, m.Name)
	}
	// The creator is enrolled by Create and named "Creator <suffix>", so it
	// sorts between Ben and Priya wherever the suffix lands.
	want := []string{"Ben Alvarez", creator.Name, "Priya Raman", "Tomas Herrera"}
	if len(got) != len(want) {
		t.Fatalf("roster = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("roster = %v, want %v", got, want)
		}
	}
}

func TestSetPasscode(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	ctx := context.Background()

	sp := newSpace(t, pool)
	if err := spaces.SetPasscode(ctx, sp.ID, "TEAM49"); err != nil {
		t.Fatal(err)
	}
	got, err := spaces.BySlug(ctx, defaultOrgID(t, pool), sp.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if got.Passcode != "TEAM49" {
		t.Fatalf("passcode = %q, want TEAM49", got.Passcode)
	}
	if err := spaces.SetPasscode(ctx, sp.ID, ""); err != nil {
		t.Fatal(err)
	}
	cleared, err := spaces.BySlug(ctx, defaultOrgID(t, pool), sp.Slug)
	if err != nil {
		t.Fatal(err)
	}
	if cleared.Passcode != "" {
		t.Fatalf("passcode = %q after clearing, want empty", cleared.Passcode)
	}
}

// The RowsAffected guards on Rename and Delete are only reachable through a
// race — the HTTP layer resolves the space first, so a nonexistent id never
// gets that far — which is exactly why they need a test that skips the
// handler and calls the store directly. Without one they are dead code that
// the whole API suite passes without.
func TestSpaceRenameAndDeleteReportAVanishedSpace(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	gone := "00000000-0000-0000-0000-000000000000"

	if err := spaces.Rename(context.Background(), gone, "Nope"); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("rename of a space that is not there: got %v, want ErrNoSpace", err)
	}
	if err := spaces.Delete(context.Background(), gone); !errors.Is(err, ErrNoSpace) {
		t.Fatalf("delete of a space that is not there: got %v, want ErrNoSpace", err)
	}
}

// The version bump is what a client reconnecting after a rename compares
// against to know its cached title is stale. Everyone already holding a socket
// gets the new title from the broadcast regardless, so nothing in the API
// suite notices if the bump goes missing.
func TestSessionRenameBumpsTheVersion(t *testing.T) {
	pool := testPool(t)
	sp, creator := newSpaceWithCreator(t, pool)
	sessions := &Sessions{Pool: pool}

	sess, err := sessions.Create(context.Background(), sp.ID, "poker", "Sprint 1", []byte(`{}`), creator.ID, 50)
	if err != nil {
		t.Fatal(err)
	}
	before, err := sessions.ByID(context.Background(), sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := sessions.Rename(context.Background(), sess.ID, sp.ID, "Sprint 2"); err != nil {
		t.Fatal(err)
	}
	after, err := sessions.ByID(context.Background(), sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if after.Version != before.Version+1 {
		t.Fatalf("version after rename: got %d, want %d", after.Version, before.Version+1)
	}
	if after.Title != "Sprint 2" {
		t.Fatalf("title after rename: got %q", after.Title)
	}

	// And the same guard on the delete path, for a session that is not there.
	if err := sessions.Delete(context.Background(), sess.ID, "00000000-0000-0000-0000-000000000000"); !errors.Is(err, ErrNoSession) {
		t.Fatalf("delete scoped to the wrong space: got %v, want ErrNoSession", err)
	}
}

// TestSpaceNeverMarshalsItsSecrets holds the json:"-" tags on Space. Handlers
// hand-build the anonymous pre-join view today, so nothing else would notice
// if a tag were dropped — and the day someone marshals a Space straight to a
// non-member, the passcode and the space's discoverability must not ride along.
func TestSpaceNeverMarshalsItsSecrets(t *testing.T) {
	b, err := json.Marshal(Space{
		ID:         "4f1b6b6e-0000-4000-8000-000000000000",
		Slug:       "platform",
		Name:       "Platform",
		Passcode:   "hunter2",
		Visibility: VisibilityOrg,
	})
	if err != nil {
		t.Fatal(err)
	}
	var got map[string]any
	if err := json.Unmarshal(b, &got); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"passcode", "Passcode", "visibility", "Visibility"} {
		if _, ok := got[key]; ok {
			t.Errorf("marshaled Space carries %q: %s", key, b)
		}
	}
	for _, key := range []string{"id", "slug", "name"} {
		if _, ok := got[key]; !ok {
			t.Errorf("marshaled Space is missing %q: %s", key, b)
		}
	}
}

// newOrg makes a second org, which the migrations do not: everything ships
// with one, and a cross-org test needs another one to be excluded from.
func newOrg(t *testing.T, pool *pgxpool.Pool) string {
	t.Helper()
	slug := "org-" + randSuffix(t)
	var id string
	if err := pool.QueryRow(context.Background(),
		"insert into orgs (slug, name, claim_value) values ($1, $2, $1) returning id::text", slug, slug).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

// newSpaceInOrg is newSpace in an org the caller names.
func newSpaceInOrg(t *testing.T, pool *pgxpool.Pool, orgID string) Space {
	t.Helper()
	creator, _ := newUser(t, pool, "Creator "+randSuffix(t))
	sp, err := (&Spaces{Pool: pool}).Create(context.Background(), orgID, t.Name(), "sp-"+randSuffix(t), "", creator.ID, VisibilityOrg, 50)
	if err != nil {
		t.Fatal(err)
	}
	return sp
}

// ownerFixture is a space with an owner who is an org member. Every row it
// writes is removed at cleanup, registered before the writes.
func ownerFixture(t *testing.T, pool *pgxpool.Pool) (Space, User, string) {
	t.Helper()
	ctx := context.Background()
	org := defaultOrgID(t, pool)
	var spaceID, ownerID string
	t.Cleanup(func() {
		if spaceID != "" {
			_, _ = pool.Exec(context.Background(), "delete from org_audit_log where space_id = $1", spaceID)
			_, _ = pool.Exec(context.Background(), "delete from spaces where id = $1", spaceID)
		}
		if ownerID != "" {
			_, _ = pool.Exec(context.Background(), "delete from org_members where org_id = $1 and user_id = $2", org, ownerID)
			_, _ = pool.Exec(context.Background(), "delete from session_tokens where user_id = $1", ownerID)
			_, _ = pool.Exec(context.Background(), "delete from users where id = $1", ownerID)
		}
	})
	sp, owner := newSpaceWithCreator(t, pool)
	spaceID, ownerID = sp.ID, owner.ID
	if err := (&Orgs{Pool: pool}).AddMember(ctx, org, owner.ID, "member"); err != nil {
		t.Fatal(err)
	}
	return sp, owner, org
}

// uniqueCode is a join code no other test writes.
func uniqueCode(t *testing.T) string {
	t.Helper()
	return strings.ToUpper("pc" + randSuffix(t))
}

// TestSetPasscodeAsOwnerRechecksInTheTransaction pins #1343: the role is read
// again in the write transaction, so a member, a revoked owner, or a demoted
// owner writes nothing and runs no audit.
func TestSetPasscodeAsOwnerRechecksInTheTransaction(t *testing.T) {
	pool := testPool(t)
	spaces := &Spaces{Pool: pool}
	ctx := context.Background()
	sp, owner, org := ownerFixture(t, pool)
	var memberID string
	t.Cleanup(func() {
		if memberID != "" {
			_, _ = pool.Exec(context.Background(), "delete from org_members where org_id = $1 and user_id = $2", org, memberID)
			_, _ = pool.Exec(context.Background(), "delete from session_tokens where user_id = $1", memberID)
			_, _ = pool.Exec(context.Background(), "delete from users where id = $1", memberID)
		}
	})
	member, _ := newUser(t, pool, "Member "+randSuffix(t))
	memberID = member.ID
	if err := (&Orgs{Pool: pool}).AddMember(ctx, org, member.ID, "member"); err != nil {
		t.Fatal(err)
	}
	if err := spaces.Join(ctx, sp.ID, member.ID); err != nil {
		t.Fatal(err)
	}
	code := uniqueCode(t)
	audited := 0
	audit := func(pgx.Tx, bool) error { audited++; return nil }
	refused := func(why, actor string) {
		t.Helper()
		if err := spaces.SetPasscodeAsOwner(ctx, sp.ID, actor, code, audit); !errors.Is(err, ErrNotOwner) {
			t.Fatalf("%s: err = %v, want ErrNotOwner", why, err)
		}
		got, _ := spaces.BySlug(ctx, org, sp.Slug)
		if got.Passcode != "" || audited != 0 {
			t.Fatalf("%s: passcode = %q, audits = %d; want nothing written", why, got.Passcode, audited)
		}
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatal(err)
		}
	}

	refused("member", member.ID)
	exec("update org_members set revoked_at = now() where org_id = $1 and user_id = $2", org, owner.ID)
	refused("revoked owner", owner.ID)
	exec("update org_members set revoked_at = null where org_id = $1 and user_id = $2", org, owner.ID)
	exec("update members set role = 'member' where space_id = $1 and user_id = $2", sp.ID, owner.ID)
	refused("demoted owner", owner.ID)
	exec("update members set role = 'owner' where space_id = $1 and user_id = $2", sp.ID, owner.ID)

	wasProtected := true
	if err := spaces.SetPasscodeAsOwner(ctx, sp.ID, owner.ID, code, func(_ pgx.Tx, w bool) error { wasProtected = w; return nil }); err != nil {
		t.Fatal(err)
	}
	if wasProtected {
		t.Fatal("an open space reported a previous code")
	}
}

// raceSetter holds blocker open with its rows locked, starts the setter on
// its own connection (tagged by application_name), and proves that backend is
// waiting on a lock before then runs and the blocker commits. It returns the
// setter's error. Every call is bounded.
func raceSetter(t *testing.T, pool *pgxpool.Pool, sp Space, owner User, blocker, then func(context.Context, pgx.Tx)) (bool, error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	cfg := pool.Config().Copy()
	app := "setter-" + randSuffix(t)
	cfg.ConnConfig.RuntimeParams["application_name"] = app
	cfg.MaxConns = 1
	setterPool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer setterPool.Close()

	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(context.Background())
	blocker(ctx, tx)

	setterCtx, stop := context.WithCancel(ctx)
	defer stop()
	audited := false
	done := make(chan error, 1)
	go func() {
		done <- (&Spaces{Pool: setterPool}).SetPasscodeAsOwner(setterCtx, sp.ID, owner.ID, uniqueCode(t), func(pgx.Tx, bool) error { audited = true; return nil })
	}()
	waiting := false
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		pollCtx, pollCancel := context.WithTimeout(ctx, time.Second)
		var n int
		err := pool.QueryRow(pollCtx, `select count(*) from pg_stat_activity
			where application_name = $1 and wait_event_type = 'Lock'`, app).Scan(&n)
		pollCancel()
		if err != nil {
			t.Fatal(err)
		}
		if waiting = n > 0; waiting {
			break
		}
	}
	if !waiting {
		stop()
		t.Fatalf("the setter never waited on a lock; it returned %v", <-done)
	}
	if then != nil {
		then(ctx, tx)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-done:
		return audited, err
	case <-time.After(5 * time.Second):
		stop()
		<-done
		t.Fatal("the setter did not return after the blocker committed")
	}
	return false, nil
}

func assertUnchanged(t *testing.T, pool *pgxpool.Pool, sp Space) {
	t.Helper()
	var code string
	var audits int
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	err := pool.QueryRow(ctx, "select coalesce((select passcode from spaces where id = $1), ''), (select count(*) from org_audit_log where space_id = $1)", sp.ID).Scan(&code, &audits)
	if err != nil {
		t.Fatal(err)
	}
	if code != "" || audits != 0 {
		t.Fatalf("passcode = %q, audit rows = %d; want nothing written", code, audits)
	}
}

// An open revocation holding only the org_members row makes the setter wait,
// and its commit turns the setter away.
func TestSetPasscodeAsOwnerWaitsOnOrgMembership(t *testing.T) {
	pool := testPool(t)
	sp, owner, org := ownerFixture(t, pool)
	audited, err := raceSetter(t, pool, sp, owner, func(ctx context.Context, tx pgx.Tx) {
		if _, err := tx.Exec(ctx, "update org_members set revoked_at = now() where org_id = $1 and user_id = $2", org, owner.ID); err != nil {
			t.Fatal(err)
		}
	}, nil)
	if !errors.Is(err, ErrNotOwner) || audited {
		t.Fatalf("err = %v, audited = %v; want ErrNotOwner and no audit", err, audited)
	}
	assertUnchanged(t, pool, sp)
}

// An open demotion holding only the members row makes the setter wait, and
// its commit turns the setter away.
func TestSetPasscodeAsOwnerWaitsOnSpaceMembership(t *testing.T) {
	pool := testPool(t)
	sp, owner, _ := ownerFixture(t, pool)
	audited, err := raceSetter(t, pool, sp, owner, func(ctx context.Context, tx pgx.Tx) {
		if _, err := tx.Exec(ctx, "update members set role = 'member' where space_id = $1 and user_id = $2", sp.ID, owner.ID); err != nil {
			t.Fatal(err)
		}
	}, nil)
	if !errors.Is(err, ErrNotOwner) || audited {
		t.Fatalf("err = %v, audited = %v; want ErrNotOwner and no audit", err, audited)
	}
	assertUnchanged(t, pool, sp)
}

// A space deletion holding the space row makes the setter wait, and its
// commit leaves the setter with ErrNoSpace (the route's 404), not a deadlock.
func TestSetPasscodeAsOwnerWaitsOnSpaceDeletion(t *testing.T) {
	pool := testPool(t)
	sp, owner, _ := ownerFixture(t, pool)
	audited, err := raceSetter(t, pool, sp, owner, func(ctx context.Context, tx pgx.Tx) {
		if _, err := tx.Exec(ctx, "delete from spaces where id = $1", sp.ID); err != nil {
			t.Fatal(err)
		}
	}, nil)
	if !errors.Is(err, ErrNoSpace) || audited {
		t.Fatalf("err = %v, audited = %v; want ErrNoSpace and no audit", err, audited)
	}
	assertUnchanged(t, pool, sp)
}

// An AddOwner-style transaction locks the owner's members row, the setter then
// takes the space and waits on that row, and the transaction inserts an audit
// row referencing the space (key share). The setter's space lock must let that
// through: the transaction commits and the setter finishes, with no deadlock.
func TestSetPasscodeAsOwnerLetsAddOwnerAuditThrough(t *testing.T) {
	pool := testPool(t)
	sp, owner, org := ownerFixture(t, pool)
	audited, err := raceSetter(t, pool, sp, owner, func(ctx context.Context, tx pgx.Tx) {
		if _, err := tx.Exec(ctx, "select 1 from members where space_id = $1 and user_id = $2 for update", sp.ID, owner.ID); err != nil {
			t.Fatal(err)
		}
	}, func(ctx context.Context, tx pgx.Tx) {
		if _, err := tx.Exec(ctx, `insert into org_audit_log (org_id, org_slug, space_id, space_slug, action)
			values ($1, 'default', $2, $3, 'space.add_owner')`, org, sp.ID, sp.Slug); err != nil {
			t.Fatalf("the AddOwner-style audit insert failed: %v", err)
		}
	})
	if err != nil || !audited {
		t.Fatalf("setter err = %v, audited = %v; want it to finish", err, audited)
	}
}
