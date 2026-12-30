package store

import (
	"context"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

// BoardRestoreWindow is how long a deleted whiteboard element keeps its content.
const BoardRestoreWindow = 15 * time.Minute

// eraseDeletedBoardText covers the boards nobody is changing: a batch erases its
// own board's. Rows a batch holds are skipped, so the two cannot deadlock.
func eraseDeletedBoardText(ctx context.Context, pool *pgxpool.Pool) error {
	if _, err := pool.Exec(ctx, `
		update board_elements set text = '', props = '{}'
		where ctid = any (array(
			select ctid from board_elements
			where deleted_at <= now() - $1::interval and (text <> '' or props <> '{}')
			for update skip locked))`, BoardRestoreWindow); err != nil {
		return fmt.Errorf("erasing deleted whiteboard text: %w", err)
	}
	return nil
}
