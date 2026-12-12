package api

import (
	"errors"
	"strconv"
	"time"

	"github.com/lets-parley/parley/internal/store"
)

func (m *metrics) deliveryStart() time.Time {
	if m == nil {
		return time.Time{}
	}
	return time.Now()
}

func (m *metrics) observeDelivery(stage, audience string, elapsed time.Duration, err error) {
	outcome := "ok"
	switch {
	case errors.Is(err, store.ErrNoSession):
		outcome = "deleted"
	case err != nil:
		outcome = "error"
	}
	m.deliveryStages.WithLabelValues(stage, audience, outcome).Observe(elapsed.Seconds())
}

func (m *metrics) observeDeliverySince(stage, audience string, start time.Time, err error) {
	if m != nil {
		m.observeDelivery(stage, audience, time.Since(start), err)
	}
}

func (m *metrics) observeVoteCommit(elapsed time.Duration, err error) {
	m.observeDelivery("vote_commit", "shared", elapsed, err)
}

func (m *metrics) observeTextWrite(guest bool, elapsed time.Duration, err error) {
	audience := "member"
	if guest {
		audience = "guest"
	}
	m.observeDelivery("socket_write", audience, elapsed, err)
}

func (m *metrics) countCoalescedDelivery() {
	if m != nil {
		m.deliveryCoalesced.Inc()
	}
}

func (m *metrics) observeNotificationArrival(sent string) {
	if m == nil {
		return
	}
	m.deliveryArrivals.Inc()
	ns, err := strconv.ParseInt(sent, 10, 64)
	if err == nil {
		elapsed := time.Since(time.Unix(0, ns))
		if elapsed >= 0 {
			m.observeDelivery("notify_arrival", "shared", elapsed, nil)
		}
	}
}
