-- Receipts are pruned by age and by count on every applied batch, under the
-- session lock.
create index board_batches_created_idx on board_batches (session_id, created_at);
