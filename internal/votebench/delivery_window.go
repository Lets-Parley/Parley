package main

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
)

const (
	receivedNotifications = "parley_room_delivery_notifications_received_total"
	listenerReconnects    = "parley_listener_reconnects_total"
	deliveryFailures      = "parley_room_delivery_failures_total"
	deliveryRepairs       = "parley_room_delivery_repairs_total"
)

type deliveryCounters map[string]int64

func parseDeliveryCounters(body io.Reader) (deliveryCounters, error) {
	counters := make(deliveryCounters)
	lines := bufio.NewScanner(body)
	for lines.Scan() {
		fields := strings.Fields(lines.Text())
		if len(fields) == 0 || fields[0] == "#" {
			continue
		}
		series := fields[0]
		family, _, _ := strings.Cut(series, "{")
		switch family {
		case receivedNotifications, listenerReconnects, deliveryFailures, deliveryRepairs:
		default:
			continue
		}
		if len(fields) != 2 {
			return nil, fmt.Errorf("invalid sample for %s", series)
		}
		value, err := strconv.ParseFloat(fields[1], 64)
		if err != nil || !(value >= 0 && value < 1<<53 && math.Trunc(value) == value) {
			return nil, fmt.Errorf("invalid counter value for %s", series)
		}
		if _, exists := counters[series]; exists {
			return nil, fmt.Errorf("duplicate sample for %s", series)
		}
		counters[series] = int64(value)
	}
	if err := lines.Err(); err != nil {
		return nil, fmt.Errorf("reading delivery counters: %w", err)
	}
	for _, required := range []string{
		receivedNotifications, listenerReconnects,
		deliveryFailures + "{path=\"local\"}",
		deliveryFailures + "{path=\"notify\"}",
		deliveryRepairs + "{path=\"local\"}",
		deliveryRepairs + "{path=\"notify\"}",
	} {
		if _, ok := counters[required]; !ok {
			return counters, fmt.Errorf("missing delivery counter %s", required)
		}
	}
	return counters, nil
}

func readDeliveryCounters(ctx context.Context, origin string) (deliveryCounters, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, origin+"/metrics", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("metrics returned HTTP %d", resp.StatusCode)
	}
	return parseDeliveryCounters(resp.Body)
}

type deliveryWindow struct {
	a, b deliveryCounters
}

func (w deliveryWindow) diagnostics() map[string]deliveryCounters {
	counters := make(map[string]deliveryCounters, 2)
	if w.a != nil {
		counters["A"] = w.a
	}
	if w.b != nil {
		counters["B"] = w.b
	}
	return counters
}

func sampleDeliveryWindow(ctx context.Context, origin string, peer *replica) (deliveryWindow, error) {
	var sample deliveryWindow
	var err error
	sample.a, err = readDeliveryCounters(ctx, origin)
	if err != nil {
		return sample, fmt.Errorf("replica A metrics: %w", err)
	}
	if peer != nil {
		sample.b, err = readDeliveryCounters(ctx, peer.url)
		if err != nil {
			return sample, fmt.Errorf("replica B metrics: %w", err)
		}
	}
	return sample, nil
}

func checkDeliveryCounters(replica string, before, after deliveryCounters) error {
	for key, value := range before {
		if key != receivedNotifications && value != after[key] {
			return fmt.Errorf("replica %s delivery counter %s changed from %d to %d", replica, key, value, after[key])
		}
	}
	for key, value := range after {
		if key != receivedNotifications && value != before[key] {
			return fmt.Errorf("replica %s delivery counter %s changed from %d to %d", replica, key, before[key], value)
		}
	}
	return nil
}

// A fresh replica must begin measured work without any evidence of a
// possibly queued warm-up repair. Receipt counters already include warm-up.
func (opening deliveryWindow) requireCleanOpening() error {
	if err := checkDeliveryCounters("A", nil, opening.a); err != nil {
		return err
	}
	return checkDeliveryCounters("B", nil, opening.b)
}

func (before deliveryWindow) validate(after deliveryWindow, votes int) error {
	if err := checkDeliveryCounters("A", before.a, after.a); err != nil {
		return err
	}
	if before.b == nil {
		return nil
	}
	if err := checkDeliveryCounters("B", before.b, after.b); err != nil {
		return err
	}
	// The first fence is before the sample. The final standup fence adds
	// one notification to the poker vote notifications.
	if arrivals, want := after.b[receivedNotifications]-before.b[receivedNotifications], int64(votes)+1; arrivals != want {
		return fmt.Errorf("replica B received %d notifications, want %d including the final fence", arrivals, want)
	}
	return nil
}
