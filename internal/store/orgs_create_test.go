package store

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"testing"
)

func orgSuffix(t *testing.T) string {
	t.Helper()
	var b [5]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return hex.EncodeToString(b[:])
}

func createOrg(t *testing.T, o *Orgs, n NewOrg) (Org, error) {
	t.Helper()
	ctx := context.Background()
	tx, err := o.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	org, err := o.Create(ctx, tx, n)
	if err != nil {
		return org, err
	}
	return org, tx.Commit(ctx)
}

func TestOrgsCreateValidates(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	s := orgSuffix(t)
	for _, c := range []struct {
		name string
		n    NewOrg
		want error
	}{
		{"uppercase slug", NewOrg{Slug: "Bad" + s, Name: "N", ClaimValue: "c" + s}, ErrBadOrgSlug},
		{"trailing hyphen", NewOrg{Slug: "b" + s + "-", Name: "N", ClaimValue: "c" + s}, ErrBadOrgSlug},
		{"long slug", NewOrg{Slug: strings.Repeat("a", 65), Name: "N", ClaimValue: "c" + s}, ErrBadOrgSlug},
		{"blank name", NewOrg{Slug: "b" + s, Name: "   ", ClaimValue: "c" + s}, ErrBadOrgName},
		{"long name", NewOrg{Slug: "b" + s, Name: strings.Repeat("n", 65), ClaimValue: "c" + s}, ErrBadOrgName},
		{"padded claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: " c" + s}, ErrBadClaimValue},
		{"long claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: strings.Repeat("c", 257)}, ErrBadClaimValue},
		{"empty slug", NewOrg{Slug: "", Name: "N", ClaimValue: "c" + s}, ErrBadOrgSlug},
		{"leading hyphen slug", NewOrg{Slug: "-b" + s, Name: "N", ClaimValue: "c" + s}, ErrBadOrgSlug},
		{"NUL name", NewOrg{Slug: "b" + s, Name: "a\x00b", ClaimValue: "c" + s}, ErrBadOrgName},
		{"newline name", NewOrg{Slug: "b" + s, Name: "a\nb", ClaimValue: "c" + s}, ErrBadOrgName},
		{"zero-width name", NewOrg{Slug: "b" + s, Name: "\u200b", ClaimValue: "c" + s}, ErrBadOrgName},
		{"zero-width pair name", NewOrg{Slug: "b" + s, Name: "\u200b\u200b", ClaimValue: "c" + s}, ErrBadOrgName},
		{"NUL claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: "c\x00" + s}, ErrBadClaimValue},
		{"zero-width claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: "c\u200b" + s}, ErrBadClaimValue},
		{"default lookalike claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: "default\u200b"}, ErrBadClaimValue},
		{"reserved claim", NewOrg{Slug: "b" + s, Name: "N", ClaimValue: "default"}, ErrBadClaimValue},
	} {
		if _, err := createOrg(t, o, c.n); !errors.Is(err, c.want) {
			t.Errorf("%s: got %v, want %v", c.name, err, c.want)
		}
	}
	org, err := createOrg(t, o, NewOrg{Slug: "b" + s, Name: "  Platform  ", ClaimValue: strings.Repeat("c", 250) + s[:6]})
	if err != nil || org.ID == "" || org.Name != "Platform" {
		t.Fatalf("valid create = %+v, %v", org, err)
	}
	for i, name := range []string{"\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645", "\U0001F468\u200d\U0001F469\u200d\U0001F467"} {
		if _, err := createOrg(t, o, NewOrg{Slug: fmt.Sprintf("j%d%s", i, s), Name: name, ClaimValue: fmt.Sprintf("j%d%s", i, s)}); err != nil {
			t.Errorf("name %q: %v, want accepted", name, err)
		}
	}
	var members int
	if err := o.Pool.QueryRow(context.Background(), "select count(*) from org_members where org_id = $1", org.ID).Scan(&members); err != nil || members != 0 {
		t.Fatalf("Create wrote %d memberships (%v), want 0", members, err)
	}
}

func TestOrgsCreateConflictsNameTheField(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	s := orgSuffix(t)
	if _, err := createOrg(t, o, NewOrg{Slug: "a" + s, Name: "A", ClaimValue: "a" + s}); err != nil {
		t.Fatal(err)
	}
	if _, err := createOrg(t, o, NewOrg{Slug: "a" + s, Name: "A", ClaimValue: "z" + s}); !errors.Is(err, ErrOrgSlugTaken) {
		t.Errorf("duplicate slug = %v, want ErrOrgSlugTaken", err)
	}
	if _, err := createOrg(t, o, NewOrg{Slug: "z" + s, Name: "A", ClaimValue: "a" + s}); !errors.Is(err, ErrClaimValueTaken) {
		t.Errorf("duplicate claim = %v, want ErrClaimValueTaken", err)
	}
}

func TestOrgsCreateRaceHasOneWinner(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	s := orgSuffix(t)
	var wg sync.WaitGroup
	errs := make([]error, 4)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = createOrg(t, o, NewOrg{Slug: "r" + s, Name: "R", ClaimValue: "r" + s})
		}()
	}
	wg.Wait()
	ok := 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case !errors.Is(err, ErrOrgSlugTaken) && !errors.Is(err, ErrClaimValueTaken):
			t.Errorf("loser got %v, want a typed conflict", err)
		}
	}
	if ok != 1 {
		t.Fatalf("%d creates succeeded, want exactly 1", ok)
	}
}

func TestSetClaimValueCollisionNamesTheHolder(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	s := orgSuffix(t)
	if _, err := createOrg(t, o, NewOrg{Slug: "h" + s, Name: "H", ClaimValue: "shared-" + s}); err != nil {
		t.Fatal(err)
	}
	if _, err := createOrg(t, o, NewOrg{Slug: "p" + s, Name: "P", ClaimValue: "p" + s}); err != nil {
		t.Fatal(err)
	}
	err := o.SetClaimValue(context.Background(), "p"+s, "shared-"+s)
	if !errors.Is(err, ErrClaimValueTaken) || !strings.Contains(err.Error(), `"h`+s+`"`) {
		t.Fatalf("collision = %v, want ErrClaimValueTaken naming org h%s", err, s)
	}
}

// An empty claim value stores none, so no token's claim can ever map into the
// org, and the creator is recorded.
func TestOrgsCreateWithoutAClaimStoresNone(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	ctx := context.Background()
	s := orgSuffix(t)
	var user string
	if err := o.Pool.QueryRow(ctx, "insert into users (name) values ('N') returning id").Scan(&user); err != nil {
		t.Fatal(err)
	}
	for _, slug := range []string{"n1" + s, "n2" + s} {
		if _, err := createOrg(t, o, NewOrg{Slug: slug, Name: "N", Admin: user}); err != nil {
			t.Fatalf("%s: %v, want two unclaimed orgs side by side", slug, err)
		}
	}
	var unclaimed int
	if err := o.Pool.QueryRow(ctx,
		"select count(*) from orgs where created_by = $1 and claim_value is null", user).Scan(&unclaimed); err != nil || unclaimed != 2 {
		t.Fatalf("unclaimed orgs created by the user = %d (%v), want 2", unclaimed, err)
	}
}

// Eight parallel creates against a cap of 3 land exactly 3 orgs.
func TestOrgsCreateCapHoldsUnderARace(t *testing.T) {
	o := &Orgs{Pool: testPool(t)}
	s := orgSuffix(t)
	var user string
	if err := o.Pool.QueryRow(context.Background(), "insert into users (name) values ('C') returning id").Scan(&user); err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	errs := make([]error, 8)
	for i := range errs {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, errs[i] = createOrg(t, o, NewOrg{Slug: fmt.Sprintf("cap%d%s", i, s), Name: "C", Admin: user, Cap: 3})
		}()
	}
	wg.Wait()
	ok := 0
	for _, err := range errs {
		switch {
		case err == nil:
			ok++
		case !errors.Is(err, ErrOrgCapReached):
			t.Errorf("refused create got %v, want ErrOrgCapReached", err)
		}
	}
	if ok != 3 {
		t.Fatalf("%d creates succeeded under a cap of 3, want 3", ok)
	}
}
