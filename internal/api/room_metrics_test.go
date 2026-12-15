package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestMetricsMeasureCommittedVoteAndRemoteSocketDelivery(t *testing.T) {
	a := metricsServer(t)
	b := testServerWith(t, testDBPool(t), Options{AllowedOrigin: testOrigin, MetricsEnabled: true})
	waitReady(t, b, true, 5*time.Second)

	fac, member, id := setupSession(t, a, "Private metric space")
	story := addStory(t, a, id, "Private metric story", fac)
	selectStory(t, a, id, story, fac)
	ws, _, err := dialWS(t, b, id, member, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	consumePresenceFrames(t, ws)

	if resp := vote(t, a, id, story, "3", member); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("cast vote: %d", resp.StatusCode)
	}
	// Any same-version presence left buffered must not count as vote delivery.
	deadline := time.Now().Add(5 * time.Second)
	for {
		env, ok := readEnvelope(t, ws, time.Until(deadline))
		if !ok {
			t.Fatal("vote did not reach the remote socket")
		}
		if len(currentStory(env, story)["votedUserIds"].([]any)) == 1 {
			break
		}
	}

	series := func(stage, audience string) string {
		return fmt.Sprintf(`parley_room_delivery_stage_seconds_count{audience=%q,outcome="ok",stage=%q}`, audience, stage)
	}
	status, local := getMetrics(t, a)
	if status != http.StatusOK || !metricLine(local, series("vote_commit", "shared"), "1") {
		t.Fatalf("one committed vote should increment the vote SQL commit histogram")
	}
	status, remote := getMetrics(t, b)
	if status != http.StatusOK {
		t.Fatalf("remote scrape: %d", status)
	}
	for _, want := range []string{
		series("notify_arrival", "shared"),
		series("state_build", "shared"),
		series("encode", "member"),
		series("encode", "guest"),
		series("socket_write", "member"),
	} {
		if !strings.Contains(remote, want+" ") {
			t.Errorf("remote delivery scrape is missing %s", want)
		}
	}
	// The counter is always exposed, so its value is what proves receipt.
	if metricLine(remote, "parley_room_delivery_notifications_received_total", "0") {
		t.Errorf("remote replica counted no received notifications")
	}
	for _, forbidden := range []string{id, story, "Private metric", "user_id=", "session_id=", "room_id="} {
		if strings.Contains(local, forbidden) || strings.Contains(remote, forbidden) {
			t.Errorf("scrape disclosed room information %q", forbidden)
		}
	}
}
