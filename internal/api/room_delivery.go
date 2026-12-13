package api

import (
	"context"
	"log/slog"
	"math"
	"sync"
	"time"

	"github.com/lets-parley/parley/internal/recovery"
)

const (
	roomDeliveryIOTimeout = time.Second
	roomRetryInterval     = 100 * time.Millisecond
	roomRetryLimit        = 3
	roomRetryCapacity     = 128 // per delivery path
)

type roomDeliveryResult uint8

const (
	roomDeliveryFailed roomDeliveryResult = iota
	roomDeliverySent
	roomDeliveryDeferred
)

type roomDeliveryPath uint8

const (
	roomSnapshot roomDeliveryPath = iota
	roomNotify
	roomDeliveryPaths
)

func (p roomDeliveryPath) label() string {
	if p == roomNotify {
		return "notify"
	}
	return "local"
}

// A pending delivery holds only a room ID and its retry state. Recovery builds
// a fresh snapshot through the same ordered, audience-aware broadcast as the
// first send.
type roomRetry struct {
	due      time.Time
	attempts int
	revision uint64
}

type roomRetries struct {
	mu       sync.Mutex
	sequence uint64
	pending  map[string]roomRetry
}

// broadcastState runs after the mutation commits. Both paths get an independent
// budget from the service lifetime. A slow local snapshot cannot hold up
// notification of a committed change to another replica.
func (a *app) broadcastState(_ context.Context, sessionID string) {
	var notification sync.WaitGroup
	notification.Go(func() {
		defer recovery.Handle("room change notification")
		a.deliverRoom(a.deliveryCtx, sessionID, roomNotify)
	})
	defer notification.Wait()
	a.deliverRoom(a.deliveryCtx, sessionID, roomSnapshot)
}

func (a *app) deliverRoom(ctx context.Context, room string, path roomDeliveryPath) {
	retries := &a.deliveryRetries[path]
	retries.mu.Lock()
	pending := retries.pending[room]
	retries.mu.Unlock()
	if a.tryRoomDelivery(ctx, room, path, false) == roomDeliverySent {
		a.completeRoomRetry(room, path, pending)
	} else if ctx.Err() == nil {
		a.queueRoomRetry(room, path)
	}
}

func (a *app) tryRoomDelivery(ctx context.Context, room string, path roomDeliveryPath, retry bool) roomDeliveryResult {
	if ctx.Err() != nil {
		return roomDeliveryFailed
	}
	timeout := roomDeliveryIOTimeout
	if path == roomSnapshot && a.pluginHost != nil {
		// One I/O budget covers the gate and surrounding queries. A snapshot
		// can also wait for a guest slot and run a synchronous state export.
		timeout += min(a.pluginHost.StateCallBudget(), time.Duration(math.MaxInt64)-timeout)
	}
	attempt, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	result := roomDeliveryFailed
	if path == roomSnapshot {
		result = a.broadcastLocal(attempt, room, retry)
	} else if a.notify(attempt, room) {
		result = roomDeliverySent
	}
	if result == roomDeliveryFailed && ctx.Err() == nil {
		a.metrics.incRoomDeliveryFailure(path.label())
	}
	return result
}

func (a *app) queueRoomRetry(room string, path roomDeliveryPath) {
	retries := &a.deliveryRetries[path]
	retries.mu.Lock()
	defer retries.mu.Unlock()
	if a.deliveryCtx.Err() != nil {
		return
	}
	retry, exists := retries.pending[room]
	if !exists {
		if len(retries.pending) == roomRetryCapacity {
			slog.Warn("room delivery retry queue full", "session", room, "path", path.label())
			return
		}
		retry.due = time.Now().Add(roomRetryInterval)
	}
	// A send already in flight may not cover this failure. Give its revision
	// a fresh budget, keeping the room's position in the pending queue.
	retries.sequence++
	retry.revision = retries.sequence
	retry.attempts = 0
	retries.pending[room] = retry
}

func (a *app) completeRoomRetry(room string, path roomDeliveryPath, sent roomRetry) {
	if sent.revision == 0 {
		return
	}
	retries := &a.deliveryRetries[path]
	retries.mu.Lock()
	defer retries.mu.Unlock()
	if retries.pending[room].revision == sent.revision {
		delete(retries.pending, room)
		a.metrics.incRoomDeliveryRepair(path.label())
	}
}

func (a *app) runRoomRetries(ctx context.Context, path roomDeliveryPath) {
	retries := &a.deliveryRetries[path]
	defer func() {
		retries.mu.Lock()
		clear(retries.pending)
		retries.mu.Unlock()
	}()
	ticker := time.NewTicker(roomRetryInterval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if room, retry := retries.startNext(time.Now()); retry.revision != 0 {
			switch a.tryRoomDelivery(ctx, room, path, true) {
			case roomDeliverySent:
				a.completeRoomRetry(room, path, retry)
			case roomDeliveryFailed:
				if ctx.Err() == nil && retries.reschedule(room, retry) {
					slog.Warn("room delivery retry limit reached", "session", room, "path", path.label())
				}
			case roomDeliveryDeferred:
				// The claim already moved this room's due time forward.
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

func (r *roomRetries) startNext(now time.Time) (string, roomRetry) {
	r.mu.Lock()
	defer r.mu.Unlock()
	var room string
	var earliest roomRetry
	for key, retry := range r.pending {
		if !retry.due.After(now) && (earliest.revision == 0 || retry.due.Before(earliest.due)) {
			room, earliest = key, retry
		}
	}
	if earliest.revision != 0 {
		// Advance at the start. A newer failure can replace this revision
		// while the send is in flight and inherits the advanced position.
		earliest.due = now.Add(roomRetryInterval)
		r.pending[room] = earliest
	}
	return room, earliest
}

// reschedule reports whether a failed attempt exhausted this revision.
func (r *roomRetries) reschedule(room string, failed roomRetry) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	retry := r.pending[room]
	if retry.revision != failed.revision {
		return false
	}
	retry.attempts++
	if retry.attempts == roomRetryLimit {
		delete(r.pending, room)
		return true
	}
	retry.due = time.Now().Add(time.Duration(retry.attempts+1) * roomRetryInterval)
	r.pending[room] = retry
	return false
}
