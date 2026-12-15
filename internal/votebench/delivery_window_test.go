package main

import (
	"strings"
	"testing"
)

func TestDeliveryWindow(t *testing.T) {
	counters := func(text string) deliveryCounters {
		t.Helper()
		value, err := parseDeliveryCounters(strings.NewReader(text))
		if err != nil {
			t.Fatal(err)
		}
		return value
	}
	sample := func(arrivals, reconnects, notifyFailures, localFailures, localRepairs string) deliveryCounters {
		return counters(receivedNotifications + " " + arrivals + "\n" +
			listenerReconnects + " " + reconnects + "\n" +
			deliveryFailures + "{path=\"notify\"} " + notifyFailures + "\n" +
			deliveryFailures + "{path=\"local\"} " + localFailures + "\n" +
			deliveryRepairs + "{path=\"notify\"} 0\n" +
			deliveryRepairs + "{path=\"local\"} " + localRepairs + "\n")
	}
	initial := sample("17", "0", "0", "0", "0")
	complete := sample("19", "0", "0", "0", "0")
	missingVote := sample("18", "0", "0", "0", "0")
	notifyFailed := sample("17", "0", "1", "0", "0")
	peerSnapshotFailed := sample("19", "0", "0", "1", "0")
	snapshotRepaired := sample("19", "0", "0", "0", "1")
	reconnected := sample("19", "1", "0", "0", "0")

	before := deliveryWindow{a: initial, b: initial}
	for _, tc := range []struct {
		name  string
		after deliveryWindow
		want  string
	}{
		{name: "vote and final fence observed", after: deliveryWindow{a: initial, b: complete}},
		{name: "notify retry still held when the fence arrives", after: deliveryWindow{a: notifyFailed, b: missingVote}, want: deliveryFailures},
		{name: "missing vote arrival on B", after: deliveryWindow{a: initial, b: missingVote}, want: "replica B received 1 notifications, want 2"},
		{name: "peer received vote but failed its snapshot", after: deliveryWindow{a: initial, b: peerSnapshotFailed}, want: deliveryFailures},
		{name: "peer rebuilt during repair", after: deliveryWindow{a: initial, b: snapshotRepaired}, want: deliveryRepairs},
		{name: "peer reconnected in window", after: deliveryWindow{a: initial, b: reconnected}, want: listenerReconnects},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := before.validate(tc.after, 1)
			if tc.want == "" {
				if err != nil {
					t.Fatal(err)
				}
			} else if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("want error containing %q, got %v", tc.want, err)
			}
		})
	}
}

func TestDeliveryCountersRequireAllSignals(t *testing.T) {
	names := []string{
		receivedNotifications, listenerReconnects,
		deliveryFailures + "{path=\"local\"}", deliveryFailures + "{path=\"notify\"}",
		deliveryRepairs + "{path=\"local\"}", deliveryRepairs + "{path=\"notify\"}",
	}
	for _, omitted := range names {
		var metrics strings.Builder
		for _, name := range names {
			if name != omitted {
				metrics.WriteString(name + " 0\n")
			}
		}
		counters, err := parseDeliveryCounters(strings.NewReader(metrics.String()))
		if err == nil || !strings.Contains(err.Error(), omitted) {
			t.Fatalf("want missing-series error for %s, got %v", omitted, err)
		}
		witness := (deliveryWindow{a: counters}).diagnostics()
		if _, exists := witness["A"][omitted]; exists || len(witness["A"]) != len(names)-1 || witness["B"] != nil {
			t.Fatalf("diagnostic sample misrepresented missing signal %s: %v", omitted, witness)
		}
	}
}

func TestCleanOpeningRejectsWarmupContamination(t *testing.T) {
	ready := deliveryCounters{receivedNotifications: 17, listenerReconnects: 0}
	if err := (deliveryWindow{a: ready, b: ready}).requireCleanOpening(); err != nil {
		t.Fatalf("healthy warm-up receipts were rejected: %v", err)
	}
	for _, event := range []string{
		deliveryFailures + "{path=\"notify\"}",
		deliveryRepairs + "{path=\"local\"}",
		listenerReconnects,
	} {
		contaminated := deliveryCounters{receivedNotifications: 17, listenerReconnects: 0}
		contaminated[event] = 1
		for _, w := range []deliveryWindow{{a: contaminated, b: ready}, {a: ready, b: contaminated}} {
			if err := w.requireCleanOpening(); err == nil || !strings.Contains(err.Error(), event) {
				t.Fatalf("opening window accepted %s: %v", event, err)
			}
		}
	}
}
