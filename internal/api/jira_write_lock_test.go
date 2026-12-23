package api

import (
	"context"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/dbtest"
	"github.com/lets-parley/parley/internal/plugin"
)

func TestJiraWriteLocksSharePluginPoolReserve(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	cfg, err := pgxpool.ParseConfig(dbtest.DSN(t))
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxConns, cfg.MinConns, cfg.MinIdleConns = 4, 0, 0
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	host := plugin.NewHost(&plugin.Store{Pool: pool}, plugin.HostConfig{})
	a := app{pool: pool, pluginHost: host, jiraWriteSlots: make(chan struct{}, 2)}

	releaseRoom := host.TryReserveLockConnection()
	if releaseRoom == nil {
		t.Fatal("could not reserve a room lock connection")
	}
	defer releaseRoom()
	room, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = room.Rollback(t.Context()) }()
	first := jiraWriteTarget{Site: "site", Key: "ABC-1", Field: "customfield_1"}
	second := jiraWriteTarget{Site: "site", Key: "ABC-2", Field: "customfield_1"}
	_, finish := a.tryJiraWriteLock(ctx, "org", first)
	if finish == nil {
		t.Fatal("Jira write could not use the available lock connection")
	}
	if _, extra := a.tryJiraWriteLock(ctx, "org", second); extra != nil {
		extra()
		finish()
		t.Fatal("second Jira write used a connection reserved for work under lock")
	}
	finish()
	_, finish = a.tryJiraWriteLock(ctx, "org", second)
	if finish == nil {
		t.Fatal("Jira write could not reuse the released lock connection")
	}
	finish()
}
