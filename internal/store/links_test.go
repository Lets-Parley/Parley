package store

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// newLink mints a link on the session with the given lifetime and returns the
// stored row alongside the plain token, which is never readable again.
func newLink(t *testing.T, links *Links, sessionID, createdBy string, lifetime time.Duration) (SessionLink, string) {
	t.Helper()
	plain, hash := NewToken()
	link, err := links.Create(context.Background(), sessionID, createdBy, hash, time.Now().Add(lifetime), 10)
	if err != nil {
		t.Fatal(err)
	}
	return link, plain
}

// clearIdentityBuckets empties the hourly identity budgets, which every test in
// this database otherwise shares.
func clearIdentityBuckets(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	for _, table := range []string{"identity_creation_buckets", "identity_creation_global_buckets"} {
		if _, err := pool.Exec(context.Background(), "delete from "+table); err != nil {
			t.Fatal(err)
		}
	}
}

func TestLinkByTokenResolvesALiveLink(t *testing.T) {
	pool := testPool(t)
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}

	link, plain := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	hash, err := HashToken(plain)
	if err != nil {
		t.Fatal(err)
	}
	got, err := links.ByToken(context.Background(), hash, LinkRedemptionCap)
	if err != nil {
		t.Fatalf("ByToken: %v", err)
	}
	if got.ID != link.ID || got.SessionID != sess.ID {
		t.Fatalf("ByToken = %+v, want link %s on session %s", got, link.ID, sess.ID)
	}
}

func TestLinkByTokenRefusesExpiredRevokedAndExhausted(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}

	_, expiredToken := newLink(t, links, sess.ID, members[0].ID, -time.Minute)
	revoked, revokedToken := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, revoked.ID); err != nil {
		t.Fatal(err)
	}
	exhausted, exhaustedToken := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	if _, err := pool.Exec(ctx, "update session_links set redemptions = $2 where id = $1", exhausted.ID, 3); err != nil {
		t.Fatal(err)
	}

	for name, plain := range map[string]string{
		"expired":   expiredToken,
		"revoked":   revokedToken,
		"exhausted": exhaustedToken,
	} {
		hash, err := HashToken(plain)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := links.ByToken(ctx, hash, 3); !errors.Is(err, ErrNoLink) {
			t.Errorf("ByToken(%s) = %v, want ErrNoLink", name, err)
		}
	}
}

func TestLinkRevokeIsIdempotentAndScopedToItsSession(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	other, otherMembers := newSession(t, pool, "Ola")
	links := &Links{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID); err != nil {
		t.Fatalf("first revoke: %v", err)
	}
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID); err != nil {
		t.Fatalf("second revoke: %v", err)
	}
	// A link belonging to another room must not be revocable through this one,
	// and the mismatch must not read as a successful no-op either.
	foreign, _ := newLink(t, links, other.ID, otherMembers[0].ID, LinkLifetime)
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, foreign.ID); !errors.Is(err, ErrNoLink) {
		t.Fatalf("cross-session revoke = %v, want ErrNoLink", err)
	}
}

func TestLinkCreateHoldsThePerSessionCap(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}

	first, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	_, hash := NewToken()
	if _, err := links.Create(ctx, sess.ID, members[0].ID, hash, time.Now().Add(LinkLifetime), 1); !errors.Is(err, ErrQuotaExceeded) {
		t.Fatalf("over-cap Create = %v, want ErrQuotaExceeded", err)
	}
	// Revoking frees the slot: the cap counts live links, not the whole
	// history, which is never deleted.
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, first.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := links.Create(ctx, sess.ID, members[0].ID, hash, time.Now().Add(LinkLifetime), 1); err != nil {
		t.Fatalf("Create after revoke: %v", err)
	}
}

func TestLinkListForSessionCarriesNoToken(t *testing.T) {
	pool := testPool(t)
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	got, err := links.ListForSession(context.Background(), sess.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || got[0].ID != link.ID {
		t.Fatalf("ListForSession = %+v, want one link %s", got, link.ID)
	}
	if got[0].Redemptions != 0 || got[0].RevokedAt != nil {
		t.Fatalf("fresh link listed as %+v", got[0])
	}
}

// A deleted link must not take its holders' contributions with it. Everything
// hanging off users cascades, so users.link_id has to be `on delete set null`.
func TestDeletingALinkKeepsItsUsersAndTheirVotes(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	guest, _ := newUser(t, pool, "Guest")
	if _, err := pool.Exec(ctx, "update users set link_id = $2 where id = $1", guest.ID, link.ID); err != nil {
		t.Fatal(err)
	}
	var storyID string
	if err := pool.QueryRow(ctx,
		"insert into stories (session_id, title, position) values ($1, 'Story', 1) returning id", sess.ID,
	).Scan(&storyID); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx,
		"insert into votes (story_id, user_id, value) values ($1, $2, '5')", storyID, guest.ID); err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, "delete from session_links where id = $1", link.ID); err != nil {
		t.Fatalf("deleting the link: %v", err)
	}

	var linkID *string
	if err := pool.QueryRow(ctx, "select link_id from users where id = $1", guest.ID).Scan(&linkID); err != nil {
		t.Fatalf("the guest did not survive their link: %v", err)
	}
	if linkID != nil {
		t.Fatalf("link_id = %v, want null", *linkID)
	}
	var votes int
	if err := pool.QueryRow(ctx, "select count(*) from votes where user_id = $1", guest.ID).Scan(&votes); err != nil {
		t.Fatal(err)
	}
	if votes != 1 {
		t.Fatalf("votes = %d, want 1", votes)
	}
}

// The middleware refuses a link guest the claim route outright; this is the
// second lock, on the statement itself. Seizing an idle room is the escalation
// a signed link most obviously invites, so neither guard stands alone.
func TestClaimFacilitatorRefusesALinkBoundUser(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	sess, members := newSession(t, pool, "Fay", "Mel")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	_, guestToken := NewToken()
	guest, err := users.CreateForLink(ctx, "Gus", link.ID, guestToken, link.ExpiresAt, LinkRedemptionCap, "10.0.0.1", 10, 500)
	if err != nil {
		t.Fatal(err)
	}
	staleFacilitator(t, pool, sess.ID)

	sessions := &Sessions{Pool: pool}
	if err := sessions.ClaimFacilitator(ctx, sess.ID, guest.ID); !errors.Is(err, ErrNotEligible) {
		t.Fatalf("link guest claim: got %v, want ErrNotEligible", err)
	}
	// The same claim from an ordinary member still succeeds, so the predicate
	// excludes link-bound users and nothing else.
	if err := sessions.ClaimFacilitator(ctx, sess.ID, members[1].ID); err != nil {
		t.Fatalf("member claim: %v", err)
	}
}

// Revoking a link closes the sessions it opened: the token rows go, so
// hub.DisconnectToken has something to sever and revalidation cannot bring
// them back. The people and their votes stay.
func TestRevokeClosesTheLinkSessionsItOpened(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	_, tokenHash := NewToken()
	guest, err := users.CreateForLink(ctx, "Gus", link.ID, tokenHash, link.ExpiresAt, LinkRedemptionCap, "10.0.0.2", 10, 500)
	if err != nil {
		t.Fatal(err)
	}

	revoked, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(revoked) != 1 || string(revoked[0]) != string(tokenHash) {
		t.Fatalf("revoke returned %d token digests, want the guest's one", len(revoked))
	}
	if _, err := users.ResolveToken(ctx, tokenHash, false); !errors.Is(err, ErrNoUser) {
		t.Fatalf("revoked link token still resolves: %v", err)
	}
	var alive bool
	if err := pool.QueryRow(ctx, "select exists (select 1 from users where id = $1)", guest.ID).Scan(&alive); err != nil {
		t.Fatal(err)
	}
	if !alive {
		t.Fatal("revoking a link deleted the guest it had minted")
	}
}

// TestIsMemberOrLinkGuestIgnoresDeadLinks keeps the membership hook
// fail-closed on its own terms. The hub happens to check the token's expiry
// first today, but a predicate that only knew about revocation would make this
// answer depend on two tables staying in step.
func TestIsMemberOrLinkGuestIgnoresDeadLinks(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}
	spaces := &Spaces{Pool: pool}

	live, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	expired, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	revoked, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)

	guests := map[string]string{}
	for name, link := range map[string]SessionLink{"live": live, "expired": expired, "revoked": revoked} {
		_, hash := NewToken()
		u, err := users.CreateForLink(ctx, "Gus", link.ID, hash, link.ExpiresAt, LinkRedemptionCap, "10.0.0.3", 10, 500)
		if err != nil {
			t.Fatal(err)
		}
		guests[name] = u.ID
	}
	// Redemption is what mints the guest, so both links are killed afterwards
	// — exactly as they die under a guest who is already connected.
	if _, err := pool.Exec(ctx,
		"update session_links set expires_at = now() - interval '1 minute' where id = $1", expired.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, revoked.ID); err != nil {
		t.Fatal(err)
	}
	stranger, _ := newUser(t, pool, "Sal")

	cases := map[string]struct {
		userID string
		want   bool
	}{
		"live":     {guests["live"], true},
		"expired":  {guests["expired"], false},
		"revoked":  {guests["revoked"], false},
		"member":   {members[0].ID, true},
		"stranger": {stranger.ID, false},
	}
	for name, tc := range cases {
		got, err := spaces.IsMemberOrLinkGuest(ctx, sess.SpaceID, sess.ID, tc.userID)
		if err != nil {
			t.Fatal(err)
		}
		if got != tc.want {
			t.Fatalf("IsMemberOrLinkGuest for the %s case = %v, want %v", name, got, tc.want)
		}
	}
}

// Deleting the room takes its links with it, and a link's death must take the
// sessions it opened too. Without that, the guest's token row outlives the
// session_links row that made it link-bound: users.link_id goes null, the
// identity resolves as an ordinary account, and a 24-hour participate-only
// guest is promoted to a full sign-in that can rename itself and mint a fresh
// unbounded token. The people and their votes still stay.
func TestDeletingTheRoomClosesItsLinkSessions(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	_, tokenHash := NewToken()
	guest, err := users.CreateForLink(ctx, "Gus", link.ID, tokenHash, link.ExpiresAt, LinkRedemptionCap, "10.0.0.4", 10, 500)
	if err != nil {
		t.Fatal(err)
	}

	if _, err := pool.Exec(ctx, "delete from sessions where id = $1", sess.ID); err != nil {
		t.Fatal(err)
	}

	if _, err := users.ResolveToken(ctx, tokenHash, false); !errors.Is(err, ErrNoUser) {
		t.Fatalf("the guest's token still resolves after the room was deleted: %v", err)
	}
	var alive bool
	if err := pool.QueryRow(ctx, "select exists (select 1 from users where id = $1)", guest.ID).Scan(&alive); err != nil {
		t.Fatal(err)
	}
	if !alive {
		t.Fatal("deleting the room deleted the guest it had minted")
	}
}

// Redemption is charged against its own per-address bucket, so a whole team
// behind one NAT can reach the redemption cap without spending — or being
// blocked by — the open-signup identity budget for that address.
func TestLinkRedemptionHasItsOwnPerAddressBucket(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	// The identity buckets are shared by every test in this database.
	clearIdentityBuckets(t, pool)
	const address = "10.0.0.9"
	for i := range LinkRedemptionCap {
		_, hash := NewToken()
		if _, err := users.CreateForLink(ctx, "Gus", link.ID, hash, link.ExpiresAt, LinkRedemptionCap, address, LinkRedemptionCap, 500); err != nil {
			t.Fatalf("redemption %d: %v", i+1, err)
		}
	}
	// The open-signup budget for the same address is untouched.
	_, openHash := NewToken()
	if _, err := users.CreateOpen(ctx, "Fay", openHash, address, 10, 500); err != nil {
		t.Fatalf("open signup after a full link: %v", err)
	}
}

// A leaked link is still not an unbounded user-row factory: the global hourly
// ceiling is charged by every redemption and refuses past it.
func TestLinkRedemptionStillHitsTheGlobalCeiling(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, members := newSession(t, pool, "Fay")
	links := &Links{Pool: pool}
	users := &Users{Pool: pool}

	link, _ := newLink(t, links, sess.ID, members[0].ID, LinkLifetime)
	// The identity buckets are shared by every test in this database.
	clearIdentityBuckets(t, pool)
	_, hash := NewToken()
	if _, err := users.CreateForLink(ctx, "Gus", link.ID, hash, link.ExpiresAt, LinkRedemptionCap, "10.0.0.10", LinkRedemptionCap, 1); err != nil {
		t.Fatal(err)
	}
	_, hash = NewToken()
	var limited *IdentityRateLimitError
	if _, err := users.CreateForLink(ctx, "Gus", link.ID, hash, link.ExpiresAt, LinkRedemptionCap, "10.0.0.11", LinkRedemptionCap, 1); !errors.As(err, &limited) {
		t.Fatalf("over-ceiling redemption = %v, want IdentityRateLimitError", err)
	}
}

// waitUntilBlockedBy polls until some backend is waiting on blocker, so the
// test commits only once the write under test really overlaps it.
func waitUntilBlockedBy(t *testing.T, pool *pgxpool.Pool, blocker int, done <-chan error) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	for {
		select {
		case err := <-done:
			t.Fatalf("write finished while the lock was held: %v", err)
		default:
		}
		var blocked bool
		if err := pool.QueryRow(ctx,
			"select exists(select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid)))", blocker,
		).Scan(&blocked); err != nil {
			t.Fatalf("waiting for the write to block: %v", err)
		}
		if blocked {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
}

const (
	demoteMember = "update members set role = 'member' where space_id = $1 and user_id = $2"
	removeMember = "delete from members where space_id = $1 and user_id = $2"
)

// A mint holds the session row, so it must not wait on a membership change
// holding the caller's member row: it fails at once with lock_not_available
// and writes nothing.
func TestLinkCreateRefusesAtOnceWhileMemberRowIsHeld(t *testing.T) {
	for name, change := range map[string]string{"demote": demoteMember, "remove": removeMember} {
		t.Run(name, func(t *testing.T) {
			pool := testPool(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			sess, _ := newSession(t, pool, "Fay", "Olu")
			links := &Links{Pool: pool}
			holdLock(t, pool, change, sess.SpaceID, sess.FacilitatorID)
			_, hash := NewToken()
			start := time.Now()
			_, err := links.Create(ctx, sess.ID, sess.FacilitatorID, hash, time.Now().Add(LinkLifetime), 10)
			var pgErr *pgconn.PgError
			if !errors.As(err, &pgErr) || pgErr.Code != "55P03" {
				t.Fatalf("mint while held: got %v, want 55P03", err)
			}
			if elapsed := time.Since(start); elapsed >= 2*time.Second {
				t.Errorf("mint took %v, want under 2s", elapsed)
			}
			var n int
			if err := pool.QueryRow(context.Background(), "select count(*) from session_links where session_id = $1", sess.ID).Scan(&n); err != nil {
				t.Fatal(err)
			}
			if n != 0 {
				t.Fatalf("links written: %d, want 0", n)
			}
		})
	}
}

// holdLock opens a transaction that runs stmt and stays open.
func holdLock(t *testing.T, pool *pgxpool.Pool, stmt string, args ...any) (pgx.Tx, int) {
	t.Helper()
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { tx.Rollback(context.Background()) })
	var pid int
	if err := tx.QueryRow(ctx, "select pg_backend_pid()").Scan(&pid); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, stmt, args...); err != nil {
		t.Fatal(err)
	}
	return tx, pid
}

func isPgCode(err error, code string) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == code
}

// A kudo and a scheduled rollover lock the session row and then the space row.
// A mint that overlaps them must wait on the session row before it holds
// anything, so neither side ever sees a deadlock.
func TestLinkCreateFollowsSessionThenSpaceOrder(t *testing.T) {
	for name, first := range map[string]string{
		"kudo":     "select 1 from sessions where id = $1 for update",
		"rollover": "update sessions set version = version + 1 where id = $1",
	} {
		t.Run(name, func(t *testing.T) {
			pool := testPool(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			sess, _ := newSession(t, pool, "Fay", "Olu")
			links := &Links{Pool: pool}
			other, pid := holdLock(t, pool, first, sess.ID)
			_, hash := NewToken()
			mint := make(chan error, 1)
			go func() {
				_, err := links.Create(ctx, sess.ID, sess.FacilitatorID, hash, time.Now().Add(LinkLifetime), 10)
				mint <- err
			}()
			waitUntilBlockedBy(t, pool, pid, mint)
			if _, err := other.Exec(ctx, "select 1 from spaces where id = $1 for update", sess.SpaceID); err != nil {
				t.Fatalf("space lock after session: %v", err)
			}
			if err := other.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if err := <-mint; err != nil {
				t.Fatalf("mint after the other write: %v", err)
			}
		})
	}
}

// A space deletion or custody edit holding the space row refuses a mint or
// revoke at once, after it has locked only the session row, so it never stalls
// room traffic or joins a cycle with the cascade. The deletion still completes.
func TestLinkWritesRefuseAtOnceWhileSpaceRowIsHeld(t *testing.T) {
	for _, mint := range []bool{true, false} {
		t.Run(fmt.Sprintf("mint=%v", mint), func(t *testing.T) {
			pool := testPool(t)
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			sess, _ := newSession(t, pool, "Fay", "Olu")
			links := &Links{Pool: pool}
			link, _ := newLink(t, links, sess.ID, sess.FacilitatorID, LinkLifetime)
			del, _ := holdLock(t, pool, "select 1 from spaces where id = $1 for update", sess.SpaceID)
			var err error
			start := time.Now()
			if mint {
				_, hash := NewToken()
				_, err = links.Create(ctx, sess.ID, sess.FacilitatorID, hash, time.Now().Add(LinkLifetime), 10)
			} else {
				_, err = links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID)
			}
			if !isPgCode(err, "55P03") {
				t.Fatalf("write while space held: got %v, want 55P03", err)
			}
			if elapsed := time.Since(start); elapsed >= 2*time.Second {
				t.Errorf("write took %v, want under 2s", elapsed)
			}
			if _, err := del.Exec(ctx, "delete from spaces where id = $1", sess.SpaceID); err != nil {
				t.Fatalf("space deletion: %v", err)
			}
			if err := del.Commit(ctx); err != nil {
				t.Fatal(err)
			}
		})
	}
}

// Revoke locks the session row before reading the facilitator, so a handoff in
// flight decides: the old facilitator is refused once it commits.
func TestLinkRevokeRechecksFacilitatorAfterHandoff(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sess, members := newSession(t, pool, "Fay", "Olu")
	links := &Links{Pool: pool}
	link, _ := newLink(t, links, sess.ID, sess.FacilitatorID, LinkLifetime)
	handoff, pid := holdLock(t, pool, "update sessions set facilitator_id = $2 where id = $1", sess.ID, members[1].ID)
	revoke := make(chan error, 1)
	go func() {
		_, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID)
		revoke <- err
	}()
	waitUntilBlockedBy(t, pool, pid, revoke)
	if err := handoff.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-revoke; !errors.Is(err, ErrNotLinkManager) {
		t.Fatalf("revoke after handoff: got %v, want ErrNotLinkManager", err)
	}
}

func TestLinkRevokeOfDeletedRoomIsNoSession(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sess, _ := newSession(t, pool, "Fay", "Olu")
	links := &Links{Pool: pool}
	link, _ := newLink(t, links, sess.ID, sess.FacilitatorID, LinkLifetime)
	if _, err := pool.Exec(ctx, "delete from sessions where id = $1", sess.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID); !errors.Is(err, ErrNoSession) {
		t.Fatalf("revoke in deleted room: got %v, want ErrNoSession", err)
	}
}

// Revoke refuses at once while a demotion holds the owner's member row, and
// the demotion decides once it commits; the facilitator can still revoke.
func TestLinkRevokeRechecksRoleAfterConcurrentDemotion(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sess, members := newSession(t, pool, "Fay", "Olu")
	owner := members[1]
	if _, err := pool.Exec(ctx, "update members set role = 'owner' where space_id = $1 and user_id = $2", sess.SpaceID, owner.ID); err != nil {
		t.Fatal(err)
	}
	links := &Links{Pool: pool}
	link, _ := newLink(t, links, sess.ID, owner.ID, LinkLifetime)
	demote, _ := holdLock(t, pool, demoteMember, sess.SpaceID, owner.ID)
	if _, err := links.Revoke(ctx, sess.ID, owner.ID, link.ID); !isPgCode(err, "55P03") {
		t.Fatalf("revoke while demotion held: got %v, want 55P03", err)
	}
	if err := demote.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := links.Revoke(ctx, sess.ID, owner.ID, link.ID); !errors.Is(err, ErrNotLinkManager) {
		t.Fatalf("revoke after demotion: got %v, want ErrNotLinkManager", err)
	}
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID); err != nil {
		t.Fatalf("facilitator revoke: %v", err)
	}
}

// A write holding the room past the 2s lock_timeout turns a mint away as
// 55P03 in about 2s, holding no pool connection longer, and writes no link.
func TestLinkCreateTimesOutOnAHeldRoom(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sess, _ := newSession(t, pool, "Fay", "Olu")
	links := &Links{Pool: pool}
	holdLock(t, pool, "select 1 from sessions where id = $1 for update", sess.ID)
	_, hash := NewToken()
	start := time.Now()
	_, err := links.Create(ctx, sess.ID, sess.FacilitatorID, hash, time.Now().Add(LinkLifetime), 10)
	if !isPgCode(err, "55P03") {
		t.Fatalf("mint while room held: got %v, want 55P03", err)
	}
	if elapsed := time.Since(start); elapsed >= 4*time.Second {
		t.Errorf("mint took %v, want under 4s", elapsed)
	}
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from session_links where session_id = $1", sess.ID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("links written: %d, want 0", n)
	}
}

// A redemption holding the link row times revoke out in about 2s, and revoke
// lets go of the room so votes are not queued behind it.
func TestLinkRevokeTimesOutOnAHeldLink(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	sess, _ := newSession(t, pool, "Fay", "Olu")
	links := &Links{Pool: pool}
	link, _ := newLink(t, links, sess.ID, sess.FacilitatorID, LinkLifetime)
	holdLock(t, pool, "select 1 from session_links where id = $1 for update", link.ID)
	start := time.Now()
	if _, err := links.Revoke(ctx, sess.ID, sess.FacilitatorID, link.ID); !isPgCode(err, "55P03") {
		t.Fatalf("revoke while link held: got %v, want 55P03", err)
	}
	if elapsed := time.Since(start); elapsed >= 4*time.Second {
		t.Errorf("revoke took %v, want under 4s", elapsed)
	}
	if _, err := pool.Exec(ctx, "select 1 from sessions where id = $1 for update nowait", sess.ID); err != nil {
		t.Fatalf("vote path after revoke: %v", err)
	}
}

// A close that commits while a mint waits on the room wins: the mint is
// ErrSessionEnded and writes no link.
func TestLinkCreateRechecksEndedAfterWait(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	sess, _ := newSession(t, pool, "Fay", "Olu")
	links := &Links{Pool: pool}
	closer, pid := holdLock(t, pool, "update sessions set ended_at = now() where id = $1", sess.ID)
	_, hash := NewToken()
	mint := make(chan error, 1)
	go func() {
		_, err := links.Create(ctx, sess.ID, sess.FacilitatorID, hash, time.Now().Add(LinkLifetime), 10)
		mint <- err
	}()
	waitUntilBlockedBy(t, pool, pid, mint)
	if err := closer.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-mint; !errors.Is(err, ErrSessionEnded) {
		t.Fatalf("mint after close: got %v, want ErrSessionEnded", err)
	}
	var n int
	if err := pool.QueryRow(ctx, "select count(*) from session_links where session_id = $1", sess.ID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	if n != 0 {
		t.Fatalf("links written: %d, want 0", n)
	}
}
