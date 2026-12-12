package api

import (
	"context"
	"log/slog"
	"sync"
	"time"
)

const (
	roomDeliveryTimeout = time.Second
	roomRetryInterval   = 100 * time.Millisecond
	roomRetryLimit      = 3
	roomRetryCapacity   = 256
)

// A local snapshot and a Postgres notification can fail independently. Each
// pending delivery holds only a room ID and its path. Recovery builds a fresh
// snapshot through the same ordered, audience-aware broadcast as the first send.
type roomDelivery struct {
	room string
	peer bool
}

func (d roomDelivery) path() string {
	if d.peer {
		return "notify"
	}
	return "local"
}

type roomRetry struct {
	due      time.Time
	attempts int
	episode  uint64
	revision uint64
}

type roomRetries struct {
	mu       sync.Mutex
	sequence uint64
	pending  map[roomDelivery]roomRetry
}

// broadcastState runs after the mutation commits. Both paths get an independent
// budget from the service lifetime, even when the requesting client has left.
func (a *app) broadcastState(_ context.Context, sessionID string) {
	a.deliverRoom(a.deliveryCtx, roomDelivery{room: sessionID})
	a.deliverRoom(a.deliveryCtx, roomDelivery{room: sessionID, peer: true})
}

func (a *app) deliverRoom(ctx context.Context, delivery roomDelivery) {
	a.deliveryRetries.mu.Lock()
	pending := a.deliveryRetries.pending[delivery]
	a.deliveryRetries.mu.Unlock()
	if a.tryRoomDelivery(ctx, delivery) {
		a.completeRoomRetry(delivery, pending)
	} else if ctx.Err() == nil {
		a.queueRoomRetry(delivery)
	}
}

func (a *app) tryRoomDelivery(ctx context.Context, delivery roomDelivery) bool {
	if ctx.Err() != nil {
		return false
	}
	attempt, cancel := context.WithTimeout(ctx, roomDeliveryTimeout)
	defer cancel()
	var sent bool
	if delivery.peer {
		sent = a.notify(attempt, delivery.room)
	} else {
		sent = a.broadcastLocal(attempt, delivery.room)
	}
	if !sent && ctx.Err() == nil {
		a.metrics.incRoomDeliveryFailure(delivery.path())
	}
	return sent
}

func (a *app) queueRoomRetry(delivery roomDelivery) {
	retries := &a.deliveryRetries
	retries.mu.Lock()
	defer retries.mu.Unlock()
	if a.deliveryCtx.Err() != nil {
		return
	}
	retry, exists := retries.pending[delivery]
	if !exists && len(retries.pending) == roomRetryCapacity {
		slog.Warn("room delivery retry queue full", "session", delivery.room, "path", delivery.path())
		return
	}
	retries.sequence++
	if !exists {
		retry = roomRetry{due: time.Now().Add(roomRetryInterval), episode: retries.sequence}
	}
	// A send that was already building a snapshot when this failure was
	// recorded may not cover it. Only retire the revision that send saw.
	retry.revision = retries.sequence
	retries.pending[delivery] = retry
}

func (a *app) completeRoomRetry(delivery roomDelivery, sent roomRetry) {
	if sent.episode == 0 {
		return
	}
	retries := &a.deliveryRetries
	retries.mu.Lock()
	defer retries.mu.Unlock()
	if retries.pending[delivery].revision == sent.revision {
		delete(retries.pending, delivery)
		a.metrics.incRoomDeliveryRepair(delivery.path())
	}
}

func (a *app) runRoomRetries(ctx context.Context) {
	retries := &a.deliveryRetries
	defer func() {
		retries.mu.Lock()
		clear(retries.pending)
		retries.mu.Unlock()
	}()
	ticker := time.NewTicker(roomRetryInterval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if delivery, retry := retries.next(time.Now()); retry.episode != 0 {
			if a.tryRoomDelivery(ctx, delivery) {
				a.completeRoomRetry(delivery, retry)
			} else if ctx.Err() == nil {
				retries.reschedule(delivery, retry)
			}
			continue
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (r *roomRetries) next(now time.Time) (roomDelivery, roomRetry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var delivery roomDelivery
	var earliest roomRetry
	for key, retry := range r.pending {
		if !retry.due.After(now) && (earliest.episode == 0 || retry.due.Before(earliest.due)) {
			delivery, earliest = key, retry
		}
	}
	return delivery, earliest
}

func (r *roomRetries) reschedule(delivery roomDelivery, failed roomRetry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	retry := r.pending[delivery]
	if retry.episode != failed.episode {
		return
	}
	retry.attempts++
	if retry.attempts == roomRetryLimit {
		delete(r.pending, delivery)
		slog.Warn("room delivery retry limit reached", "session", delivery.room, "path", delivery.path())
		return
	}
	retry.due = time.Now().Add(time.Duration(retry.attempts+1) * roomRetryInterval)
	r.pending[delivery] = retry
}
