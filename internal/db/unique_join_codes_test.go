package db

import (
	"context"
	"io"
	"log/slog"
	"regexp"
	"testing"
)

const uniqueJoinCodesVersion = 62

// Three spaces share one code and a fourth is open. The oldest keeps its code,
// the two later holders get fresh 8-character codes with an audit row each,
// the open space is untouched, and the unique index refuses a new duplicate.
func TestUniqueJoinCodesResolvesDuplicates(t *testing.T) {
	ctx := context.Background()
	pool := scratchPool(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))

	if err := Migrate(ctx, pool, log, upTo(t, uniqueJoinCodesVersion-1)); err != nil {
		t.Fatalf("migrate to %d: %v", uniqueJoinCodesVersion-1, err)
	}
	if _, err := pool.Exec(ctx, `
		insert into spaces (slug, name, passcode, created_at) values
		  ('oldest', 'Oldest', 'ACDEFG', now() - interval '3 days'),
		  ('middle', 'Middle', 'ACDEFG', now() - interval '2 days'),
		  ('newest', 'Newest', 'ACDEFG', now() - interval '1 day'),
		  ('unique', 'Unique', 'HJKMNP', now()),
		  ('open-a', 'Open A', '', now()),
		  ('open-b', 'Open B', '', now());`); err != nil {
		t.Fatalf("seed: %v", err)
	}

	if err := Migrate(ctx, pool, log, MigrationsFS); err != nil {
		t.Fatalf("upgrade: %v", err)
	}

	codes := map[string]string{}
	rows, err := pool.Query(ctx, "select slug, passcode from spaces")
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var slug, code string
		if err := rows.Scan(&slug, &code); err != nil {
			t.Fatal(err)
		}
		codes[slug] = code
	}
	if codes["oldest"] != "ACDEFG" || codes["unique"] != "HJKMNP" || codes["open-a"] != "" || codes["open-b"] != "" {
		t.Fatalf("migration disturbed a code it should have kept: %v", codes)
	}
	shape := regexp.MustCompile(`^[ACDEFGHJKMNPQRTUVWXY34679]{8}$`)
	for _, slug := range []string{"middle", "newest"} {
		if !shape.MatchString(codes[slug]) {
			t.Errorf("%s got %q, want a fresh 8-character code", slug, codes[slug])
		}
	}
	if codes["middle"] == codes["newest"] {
		t.Fatal("the two rotated spaces were given the same code")
	}

	var audited int
	if err := pool.QueryRow(ctx, `
		select count(*) from org_audit_log
		where action = 'space.passcode.rotate' and space_slug in ('middle', 'newest')`).Scan(&audited); err != nil {
		t.Fatal(err)
	}
	if audited != 2 {
		t.Fatalf("got %d audit rows for forced rotations, want 2", audited)
	}

	if _, err := pool.Exec(ctx, "update spaces set passcode = 'HJKMNP' where slug = 'oldest'"); err == nil {
		t.Fatal("the unique index accepted a duplicate code")
	}
}
