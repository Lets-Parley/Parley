package db

import (
	"context"
	"io"
	"log/slog"
	"testing"
)

// The version is bumped by the database, so a pod running older SQL that
// writes a setting without touching the version still moves it forward.
func TestSettingsVersionBumpsOnAnyWriteOfASetting(t *testing.T) {
	pool := scratchPool(t)
	ctx := context.Background()
	if err := Migrate(ctx, pool, slog.New(slog.NewTextHandler(io.Discard, nil)), MigrationsFS); err != nil {
		t.Fatal(err)
	}
	var id string
	if err := pool.QueryRow(ctx, "insert into users (name) values ('Ada') returning id").Scan(&id); err != nil {
		t.Fatal(err)
	}
	version := func() int64 {
		var v int64
		if err := pool.QueryRow(ctx, "select settings_version from users where id = $1", id).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	for _, step := range []struct {
		sql  string
		want int64
	}{
		{"update users set announce_throws = true where id = $1", 1},
		{"update users set notification_sounds = true where id = $1", 2},
		{"update users set announce_throws = true where id = $1", 2}, // unchanged value
		{"update users set name = 'Ada L' where id = $1", 2},
		{"update users set notification_sounds = false, announce_throws = false where id = $1", 3},
	} {
		if _, err := pool.Exec(ctx, step.sql, id); err != nil {
			t.Fatal(err)
		}
		if got := version(); got != step.want {
			t.Fatalf("after %q: settings_version = %d, want %d", step.sql, got, step.want)
		}
	}
}
