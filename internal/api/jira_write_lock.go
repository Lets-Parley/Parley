package api

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

const jiraWriteLockClass int32 = 0x6a697261

func (a *app) tryJiraWriteLock(ctx context.Context, orgID string, target jiraWriteTarget) (pgx.Tx, func()) {
	if cap(a.jiraWriteSlots) == 0 {
		return nil, nil
	}
	select {
	case a.jiraWriteSlots <- struct{}{}:
	case <-ctx.Done():
		return nil, nil
	}
	var releaseLock func()
	release := func() {
		if releaseLock != nil {
			releaseLock()
		}
		<-a.jiraWriteSlots
	}
	if h := a.pluginHost; h != nil && h.Store != nil && h.Store.Pool == a.pool {
		releaseLock = h.TryReserveLockConnection()
		if releaseLock == nil {
			release()
			return nil, nil
		}
	}
	tx, err := a.pool.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.ReadCommitted})
	if err != nil {
		release()
		return nil, nil
	}
	finish := func() {
		end, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = tx.Rollback(end)
		release()
	}
	var locked bool
	if err := tx.QueryRow(ctx, `select pg_try_advisory_xact_lock($1,
		hashtext(jsonb_build_array($2::text, $3::text, $4::text, $5::text)::text))`,
		jiraWriteLockClass, orgID, target.Site, target.Key, target.Field).Scan(&locked); err != nil || !locked {
		finish()
		return nil, nil
	}
	return tx, finish
}
