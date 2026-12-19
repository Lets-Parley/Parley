package api

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"
)

// flickRoom is a room with the member seated live and a socket for the
// facilitator, who is the target.
func flickRoom(t *testing.T, name string) (srv func(body string) (int, string), facID string, frame func() map[string]any) {
	t.Helper()
	s := testServer(t)
	fac, member, id := setupSession(t, s, name)
	liveSeat(t, s, id, member)
	facID = userID(t, s, fac)
	ws, _, err := dialWS(t, s, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ws.Close() })
	consumePresenceFrames(t, ws)
	post := func(body string) (int, string) {
		code, _, b := throwReq(t, s, "POST", "/api/sessions/"+id+"/emote", body, member)
		return code, b
	}
	return post, facID, func() map[string]any { return emoteFrame(t, ws) }
}

func TestAFlickRidesTheThrowFrameClamped(t *testing.T) {
	post, facID, frame := flickRoom(t, "Flick Clamp Space")
	cases := []struct{ flick, want string }{
		{`{"spd":120}`, "map[spd:120]"},
		{`{"spd":10}`, "map[spd:75]"},
	}
	for _, c := range cases {
		if code, b := post(`{"emote":"heart","to":"` + facID + `","flick":` + c.flick + `}`); code != http.StatusNoContent {
			t.Fatalf("flick %s = %d %s", c.flick, code, b)
		}
		if got := fmt.Sprint(frame()["flick"]); got != c.want {
			t.Errorf("flick %s: frame flick = %s, want %s", c.flick, got, c.want)
		}
	}
}

func TestADefaultOrEmptyFlickIsOmitted(t *testing.T) {
	post, facID, frame := flickRoom(t, "Flick Omit Space")
	for _, body := range []string{
		`{"emote":"heart","to":"` + facID + `","flick":{"spd":100}}`,
		`{"emote":"heart","to":"` + facID + `","flick":{}}`,
		`{"emote":"party","flick":{"spd":90}}`,
	} {
		if code, b := post(body); code != http.StatusNoContent {
			t.Fatalf("%s = %d %s", body, code, b)
		}
		if f, ok := frame()["flick"]; ok {
			t.Errorf("%s: frame carries flick %v", body, f)
		}
	}
}

func TestAFlickOfTheWrongTypeIsA400(t *testing.T) {
	post, facID, _ := flickRoom(t, "Flick Type Space")
	for _, f := range []string{`{"spd":"x"}`, `{"spd":1.5}`, `[1,2]`, `"fast"`} {
		if code, b := post(`{"emote":"heart","to":"` + facID + `","flick":` + f + `}`); code != http.StatusBadRequest {
			t.Errorf("flick %s = %d %s, want 400", f, code, b)
		}
	}
	// The body decodes before the self check, so a self emote is refused too.
	if code, b := post(`{"emote":"party","flick":{"spd":"x"}}`); code != http.StatusBadRequest {
		t.Errorf("self emote with a bad flick = %d %s, want 400", code, b)
	}
}

func TestFlickedThrowsSpendTheSameTokens(t *testing.T) {
	post, facID, _ := flickRoom(t, "Flick Limit Space")
	// The pair bucket holds two: two flicked throws empty it, so a plain one
	// is refused by it, exactly as after two plain throws.
	for i := 0; i < 2; i++ {
		if code, b := post(`{"emote":"heart","to":"` + facID + `","flick":{"spd":80}}`); code != http.StatusNoContent {
			t.Fatalf("flicked throw %d = %d %s", i, code, b)
		}
	}
	if code, b := post(`{"emote":"heart","to":"` + facID + `"}`); code != http.StatusTooManyRequests || !strings.Contains(b, `"limit":"pair"`) {
		t.Fatalf("third throw = %d %s, want 429 pair", code, b)
	}
}

func TestTheRelayCarriesAFlickOnlyWhenThrown(t *testing.T) {
	post, facID, frame := flickRoom(t, "Flick Relay Space")
	ctx := context.Background()
	listener, err := testDBPool(t).Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Release()
	if _, err := listener.Exec(ctx, "listen "+emoteChannel); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		body   string
		fields int
		tail   string
	}{
		{`{"emote":"heart","to":"` + facID + `"}`, 7, " on"},
		{`{"emote":"heart","to":"` + facID + `","flick":{"spd":131}}`, 8, " on 130"},
	} {
		if code, b := post(c.body); code != http.StatusNoContent {
			t.Fatalf("%s = %d %s", c.body, code, b)
		}
		frame()
		wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		n, err := listener.Conn().WaitForNotification(wctx)
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		if got := len(strings.Fields(n.Payload)); got != c.fields || !strings.HasSuffix(n.Payload, c.tail) {
			t.Errorf("%s: payload %q has %d fields, want %d ending %q", c.body, n.Payload, got, c.fields, c.tail)
		}
	}
}

func TestTheReceiverAcceptsSixOrSevenFieldsAndReclamps(t *testing.T) {
	srvA := testServer(t)
	srvB := secondInstance(t)
	fac, member, id := setupSession(t, srvA, "Flick Receiver Space")
	mel, fred := userID(t, srvA, member), userID(t, srvA, fac)
	waitReady(t, srvB, true, 10*time.Second)
	witness, _, err := dialWS(t, srvB, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer witness.Close()
	consumePresenceFrames(t, witness)
	pool := testDBPool(t)
	notify := func(payload string) {
		t.Helper()
		if _, err := pool.Exec(context.Background(), "select pg_notify($1, $2)", emoteChannel, "other-instance "+id+" "+payload); err != nil {
			t.Fatal(err)
		}
	}
	// Malformed first: each would arrive before the valid ones and fail them.
	notify(mel + " laugh " + fred + " bad1 on x")
	notify(mel + " laugh " + fred + " bad2 on 90 100")
	notify(mel + " laugh " + fred + " bad3 on 1.5")
	for _, c := range []struct{ payload, id, flick string }{
		{mel + " heart " + fred + " six on", "six", "<nil>"},
		{mel + " heart " + fred + " seven on 10", "seven", "map[spd:75]"},
		{mel + " heart " + fred + " dflt on 100", "dflt", "<nil>"},
		{mel + " party - self on 90", "self", "<nil>"},
	} {
		notify(c.payload)
		got := emoteFrame(t, witness)
		if got["id"] != c.id || fmt.Sprint(got["flick"]) != c.flick {
			t.Errorf("%q: frame %v, want id %s flick %s", c.payload, got, c.id, c.flick)
		}
	}
}
