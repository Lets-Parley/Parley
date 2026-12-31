package api

import (
	"context"
	"net/http"
	"testing"
)

func TestDelayedRemovalAfterHandoff(t *testing.T) {
	ctx := context.Background()
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin})
	fac, member, id := setupSession(t, srv, "Delayed Removal")
	_, body := doJSON(t, srv, http.MethodGet, "/api/me", "", member)
	target := body["id"].(string)
	if _, err := pool.Exec(ctx, "insert into session_participants(session_id,user_id) values ($1,$2) on conflict do nothing", id, target); err != nil {
		t.Fatal(err)
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, "update sessions set facilitator_id=$2 where id=$1", id, target); err != nil {
		t.Fatal(err)
	}
	result := delayedJSONRequest(srv, http.MethodPost, "/api/sessions/"+id+"/participants/"+target+"/remove", "{}", fac)
	waitForBlockedMutation(t, pool, tx.Conn().PgConn().PID(), result)
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if status := <-result; status != http.StatusForbidden {
		t.Fatalf("former facilitator got %d, want 403", status)
	}
	var retained bool
	if err := pool.QueryRow(ctx, "select exists(select 1 from session_participants where session_id=$1 and user_id=$2)", id, target).Scan(&retained); err != nil || !retained {
		t.Fatalf("new facilitator seat retained = %t, err = %v", retained, err)
	}
}
