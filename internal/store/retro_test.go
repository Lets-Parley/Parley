package store

import (
	"context"
	"testing"
)

func TestRetroClaimIsUniqueAndLocalToTheSpace(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	sessions := Sessions{Pool: pool}
	sp, owner := newSpaceWithCreator(t, pool)
	other, err := (&Spaces{Pool: pool}).Create(ctx, newOrg(t, pool), "Other", sp.Slug, "", owner.ID, VisibilityOrg, 50)
	if err != nil {
		t.Fatal(err)
	}
	create := func(spaceID string) (Session, error) {
		return sessions.Create(ctx, spaceID, "core.retro", "Review", []byte("{}"), owner.ID, 50)
	}
	prev, err := create(sp.ID)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, pool, "update sessions set ended_at = now() where id = $1", prev.ID)
	if _, err := create(other.ID); err != nil {
		t.Fatal(err)
	}
	type result struct {
		room Session
		err  error
	}
	results := make(chan result, 2)
	for range 2 {
		go func() {
			room, err := create(sp.ID)
			results <- result{room, err}
		}()
	}
	a, b := <-results, <-results
	if a.err != nil || b.err != nil {
		t.Fatalf("concurrent creates: %v, %v", a.err, b.err)
	}
	var next string
	if err := pool.QueryRow(ctx, "select session_id from retro_predecessors where previous_session_id=$1", prev.ID).Scan(&next); err != nil {
		t.Fatal(err)
	}
	if next != a.room.ID && next != b.room.ID {
		t.Fatal("claim went to another space")
	}
	if err := sessions.Delete(ctx, next, sp.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := create(sp.ID); err != nil {
		t.Fatal(err)
	}
	var consumed bool
	if err := pool.QueryRow(ctx, "select session_id is null from retro_predecessors where previous_session_id=$1", prev.ID).Scan(&consumed); err != nil || !consumed {
		t.Fatalf("expected a consumed claim, got %v, %v", consumed, err)
	}
}
