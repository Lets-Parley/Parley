package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/board"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// boardID is a stable uuid for element or batch n.
func boardID(n int) string { return fmt.Sprintf("00000000-0000-4000-8000-%012d", n) }

func noteOp(n int) string {
	return fmt.Sprintf(`{"op":"create","id":%q,"type":"note","x":1,"y":2,"w":100,"h":80,"z":"a0","text":"note %d","props":{"color":"yellow"}}`, boardID(n), n)
}

type boardRoom struct {
	t     *testing.T
	pool  *pgxpool.Pool
	srv   *httptest.Server
	id    string
	batch int
}

func newBoard(t *testing.T, name string) (r *boardRoom, fac, guest *http.Cookie) {
	t.Helper()
	pool := testPool(t)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin, WhiteboardEnabled: true})
	fac, id, guest := mintAndRedeemKind(t, srv, name, board.Name)
	return &boardRoom{t: t, pool: pool, srv: srv, id: id, batch: 900000}, fac, guest
}

func (r *boardRoom) send(who *http.Cookie, action, body string, want int, code string) map[string]any {
	r.t.Helper()
	resp, out := doJSON(r.t, r.srv, "POST", "/api/sessions/"+r.id+"/actions/"+action, body, who)
	got, _ := out["code"].(string)
	if resp.StatusCode != want || got != code {
		r.t.Fatalf("%s %.200s: got %d %v, want %d %q", action, body, resp.StatusCode, out, want, code)
	}
	return out
}

func (r *boardRoom) apply(who *http.Cookie, want int, code string, ops ...string) map[string]any {
	r.t.Helper()
	r.batch++
	return r.send(who, "apply", fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(r.batch), strings.Join(ops, ",")), want, code)
}

func (r *boardRoom) read(who *http.Cookie) (version float64, st board.State) {
	r.t.Helper()
	resp, out := doJSON(r.t, r.srv, "GET", "/api/sessions/"+r.id, "", who)
	if resp.StatusCode != 200 {
		r.t.Fatalf("reading the board: %d %v", resp.StatusCode, out)
	}
	raw, _ := json.Marshal(out["state"])
	if strings.Contains(string(raw), "linkId") || strings.Contains(string(raw), "changedVersion") {
		r.t.Fatalf("state carries a server-only column: %s", raw)
	}
	if err := json.Unmarshal(raw, &st); err != nil {
		r.t.Fatal(err)
	}
	return out["version"].(float64), st
}

// receipt checks a batch's version and, in order, each touched element's
// number, geoRev, textRev, styleRev and gen.
func (r *boardRoom) receipt(out map[string]any, version float64, want ...[5]int) {
	r.t.Helper()
	elements := []any{}
	for _, e := range want {
		elements = append(elements, map[string]any{"id": boardID(e[0]), "geoRev": float64(e[1]),
			"textRev": float64(e[2]), "styleRev": float64(e[3]), "gen": float64(e[4])})
	}
	expected := map[string]any{"batch_id": boardID(r.batch), "version": version, "elements": elements}
	if !reflect.DeepEqual(out, expected) {
		r.t.Fatalf("receipt = %v, want %v", out, expected)
	}
}

func op(name string, n int, rest string) string {
	return fmt.Sprintf(`{"op":%q,"id":%q%s}`, name, boardID(n), rest)
}

func TestBoardOps(t *testing.T) {
	r, fac, guest := newBoard(t, "Board ops")
	before, _ := r.read(fac)
	out := r.apply(guest, 200, "",
		noteOp(1),
		op("create", 2, `,"type":"text","x":0,"y":0,"w":50,"h":50,"z":"a1","props":{"size":"l"}`),
		op("create", 3, `,"type":"shape","x":0,"y":0,"w":50,"h":50,"z":"a2","props":{"kind":"diamond","color":"blue"}`),
		op("create", 4, `,"type":"sticker","x":0,"y":0,"w":50,"h":50,"z":"a3","props":{"name":"party"}`))
	r.receipt(out, before+1, [5]int{1, 1, 1, 1, 1}, [5]int{2, 1, 1, 1, 1}, [5]int{3, 1, 1, 1, 1}, [5]int{4, 1, 1, 1, 1})
	out = r.apply(guest, 200, "",
		op("move", 1, `,"x":-5,"y":6`),
		op("resize", 1, `,"x":7,"y":8,"w":200,"h":160`),
		op("reorder", 1, `,"z":"b0"`),
		op("style", 1, `,"props":{"color":"pink"}`),
		op("text", 1, `,"text":"edited","rev":1`),
		op("delete", 4, ``))
	r.receipt(out, before+2, [5]int{1, 4, 2, 2, 1}, [5]int{4, 1, 1, 1, 2})
	version, st := r.read(fac)
	if version != before+2 || len(st.Elements) != 3 {
		t.Fatalf("version %v with %d elements, want %v with 3", version, len(st.Elements), before+2)
	}
	e := st.Elements[2] // b0 sorts last
	if e.ID != boardID(1) || e.X != 7 || e.Y != 8 || e.W != 200 || e.H != 160 || e.Z != "b0" || e.Text != "edited" ||
		e.Props["color"] != "pink" || e.GeoRev != 4 || e.StyleRev != 2 || e.TextRev != 2 || e.Gen != 1 || e.AuthorID == "" {
		t.Fatalf("edited note = %+v", e)
	}

	// Every touched row carries the version that touched it; the tombstone too.
	pool := r.pool
	var stamped bool
	if err := pool.QueryRow(t.Context(), `select
		(select changed_version from board_elements where session_id = $1 and id = $2) = $5
		and (select changed_version from board_elements where session_id = $1 and id = $3) = $5 - 1
		and (select changed_version = $5 and gen = 2 and deleted_at is not null and deleted_by = author_id and deleted_batch = $6
			from board_elements where session_id = $1 and id = $4)`,
		r.id, boardID(1), boardID(2), boardID(4), int64(version), boardID(r.batch)).Scan(&stamped); err != nil || !stamped {
		t.Fatalf("stored versions or tombstone columns are wrong (%v)", err)
	}
}

func TestBoardConflicts(t *testing.T) {
	r, fac, guest := newBoard(t, "Board conflicts")
	r.apply(fac, 200, "", noteOp(1), noteOp(2))
	version, _ := r.read(fac)

	if out := r.apply(fac, 409, "stale", op("move", 2, `,"x":50,"y":50`), op("text", 1, `,"text":"late","rev":7`)); out["op"] != 1.0 {
		t.Fatalf("refusal = %v, want op 1", out)
	}
	r.apply(fac, 409, "stale", op("move", 1, `,"x":0,"y":0,"rev":9`))
	r.apply(fac, 409, "stale", op("delete", 1, `,"rev":9`))
	r.apply(fac, 409, "stale", noteOp(1))
	for _, o := range []string{
		op("resize", 1, `,"x":0,"y":0,"w":50,"h":50`),
		op("style", 1, `,"props":{"color":"red"}`),
		op("text", 1, `,"text":"not mine","rev":1`),
		op("delete", 1, ``),
	} {
		r.apply(guest, 409, "forbidden", o)
	}
	// All or nothing: none of the refused batches moved anything.
	if v, st := r.read(fac); v != version || st.Elements[1].X != 1 {
		t.Fatalf("a refused batch left version %v (was %v) and %+v", v, version, st.Elements)
	}
	// Anyone moves and reorders; the facilitator edits what a guest made.
	r.apply(guest, 200, "", op("move", 1, `,"x":9,"y":9`), op("reorder", 1, `,"z":"c"`), noteOp(3))
	r.apply(fac, 200, "", op("text", 3, `,"text":"tidied","rev":1`))

	r.send(guest, "freeze", `{}`, 403, "")
	r.send(fac, "freeze", `{}`, 204, "")
	if _, st := r.read(guest); !st.Frozen {
		t.Fatal("the board is not frozen")
	}
	r.apply(guest, 409, "frozen", op("move", 1, `,"x":0,"y":0`))
	r.apply(fac, 200, "", op("move", 1, `,"x":0,"y":0`))
	r.send(fac, "unfreeze", `{}`, 204, "")

	// A deleted element is gone, whichever way it is asked for, and is quoted
	// nowhere.
	r.apply(fac, 200, "", op("delete", 2, ``))
	for _, o := range []string{op("move", 2, `,"x":0,"y":0`), op("text", 2, `,"text":"x","rev":1`), op("delete", 2, ``), noteOp(2), op("delete", 77, ``)} {
		out := r.apply(fac, 409, "gone", o)
		if raw, _ := json.Marshal(out); strings.Contains(string(raw), "note 2") || strings.Contains(string(raw), boardID(2)) {
			t.Fatalf("refusal quotes a deleted element: %s", raw)
		}
	}
	for _, who := range []*http.Cookie{fac, guest} {
		_, st := r.read(who)
		for _, e := range st.Elements {
			if e.ID == boardID(2) {
				t.Fatal("state carries a deleted element")
			}
		}
	}
}

// Each op is guarded by its own counter. The counters all differ, so a guard
// wired to the wrong one accepts a stale rev or refuses a current one.
func TestBoardGuards(t *testing.T) {
	r, fac, _ := newBoard(t, "Board guards")
	setup := func(n int) {
		t.Helper()
		r.apply(fac, 200, "", noteOp(n),
			op("move", n, `,"x":0,"y":0`), op("move", n, `,"x":0,"y":0`), op("move", n, `,"x":0,"y":0`),
			op("text", n, `,"text":"a","rev":1`), op("text", n, `,"text":"b","rev":2`),
			op("style", n, `,"props":{"color":"red"}`))
	} // geoRev 4, textRev 3, styleRev 2, gen 1
	for i, c := range []struct {
		op, fields string
		rev        int
	}{
		{"move", `,"x":1,"y":1`, 4},
		{"resize", `,"x":1,"y":1,"w":50,"h":50`, 4},
		{"reorder", `,"z":"b"`, 4},
		{"text", `,"text":"c"`, 3},
		{"style", `,"props":{"color":"blue"}`, 2},
		{"delete", ``, 1},
	} {
		n := 10 + i
		setup(n)
		for stale := 1; stale <= 4; stale++ {
			if stale != c.rev {
				r.apply(fac, 409, "stale", op(c.op, n, fmt.Sprintf(`%s,"rev":%d`, c.fields, stale)))
			}
		}
		r.apply(fac, 200, "", op(c.op, n, fmt.Sprintf(`%s,"rev":%d`, c.fields, c.rev)))
	}
	time.Sleep(time.Second) // refill the caller's budget

	// A delete can also be guarded by what others may have changed.
	setup(20)
	for _, guards := range []string{
		`,"geoRev":3,"textRev":3,"styleRev":2`,
		`,"geoRev":4,"textRev":2,"styleRev":2`,
		`,"geoRev":4,"textRev":3,"styleRev":1`,
		`,"rev":2,"geoRev":4,"textRev":3,"styleRev":2`,
	} {
		r.apply(fac, 409, "stale", op("delete", 20, guards))
	}
	r.apply(fac, 400, "invalid", op("move", 20, `,"x":0,"y":0,"textRev":3`))
	r.apply(fac, 200, "", op("delete", 20, `,"rev":1,"geoRev":4,"textRev":3,"styleRev":2`))
}

func TestBoardRefusesMalformedBatches(t *testing.T) {
	r, fac, _ := newBoard(t, "Board invalid")
	r.apply(fac, 200, "", noteOp(1), op("create", 2, `,"type":"sticker","x":0,"y":0,"w":50,"h":50,"z":"a","props":{"name":"heart"}`))
	version, _ := r.read(fac)
	geo := `,"x":0,"y":0,"w":50,"h":50,"z":"a"`
	for _, o := range []string{
		op("create", 5, `,"type":"section"`+geo+`,"props":{"color":"red"}`),
		op("create", 5, `,"type":"arrow"`+geo+`,"props":{}`),
		op("create", 5, `,"type":"note"`+geo),
		op("create", 5, `,"type":"note"`+geo+`,"props":{"color":"#ff0000"}`),
		op("create", 5, `,"type":"note"`+geo+`,"props":{"color":"red","onclick":"x"}`),
		op("create", 5, `,"type":"note"`+geo+`,"props":{"color":"red"`+strings.Repeat(" ", 1024)+`}`),
		op("create", 5, `,"type":"note"`+geo+`,"text":"a\u0000b","props":{"color":"red"}`),
		op("create", 5, `,"type":"sticker"`+geo+`,"text":"x","props":{"name":"heart"}`),
		op("move", 1, `,"x":100001,"y":0`),
		op("move", 1, `,"x":0`),
		op("resize", 1, `,"x":0,"y":0,"w":15,"h":50`),
		op("resize", 1, `,"x":0,"y":0,"w":50,"h":4001`),
		op("reorder", 1, `,"z":"`+strings.Repeat("a", 65)+`"`),
		op("reorder", 1, `,"z":""`),
		op("text", 1, `,"text":"no rev"`),
		op("text", 1, `,"text":"`+strings.Repeat("é", 501)+`","rev":1`),
		op("text", 2, `,"text":"on a sticker","rev":1`),
		op("style", 1, `,"props":{"name":"heart"}`),
		op("text", 1, `,"text":"`+strings.Repeat("a", 499)+"\U0001F600"+`","rev":1`), // 501 UTF-16 units
		op("explode", 1, ``),
		`{"op":"delete","id":"nope"}`,
	} {
		r.apply(fac, 400, "invalid", o)
	}
	r.apply(fac, 400, "invalid")
	r.apply(fac, 400, "invalid", op("move", 1, `,"x":0,"y":0,"parentId":"x"`))
	r.send(fac, "apply", fmt.Sprintf(`{"batch_id":%q,"ops":[%s],"force":true}`, boardID(7), noteOp(6)), 400, "invalid")
	r.send(fac, "apply", `{"batch_id":"nope","ops":[`+noteOp(6)+`]}`, 400, "invalid")

	many := make([]string, 101)
	for i := range many {
		many[i] = op("move", 1, `,"x":0,"y":0`)
	}
	r.apply(fac, 413, "too_large", many...)
	r.apply(fac, 413, "", op("text", 1, `,"text":"`+strings.Repeat("a", 65<<10)+`","rev":1`))
	if v, _ := r.read(fac); v != version {
		t.Fatalf("a refused batch moved the version from %v to %v", version, v)
	}
	r.apply(fac, 200, "", many[:100]...)
	r.apply(fac, 200, "", op("text", 1, `,"text":"`+strings.Repeat("a", 498)+"\U0001F600"+`","rev":1`))
}

func TestBoardRetriedBatch(t *testing.T) {
	r, fac, guest := newBoard(t, "Board retry")
	body := fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(800), noteOp(1))
	first := r.send(guest, "apply", body, 200, "")
	r.apply(fac, 200, "", op("move", 1, `,"x":40,"y":40`))
	version, _ := r.read(fac)

	if again := r.send(guest, "apply", body, 200, ""); fmt.Sprint(again) != fmt.Sprint(first) {
		t.Fatalf("retry answered %v, want the stored %v", again, first)
	}
	if v, st := r.read(fac); v != version || len(st.Elements) != 1 || st.Elements[0].X != 40 {
		t.Fatalf("a retry changed the board: version %v (was %v), %+v", v, version, st.Elements)
	}
	r.send(guest, "apply", strings.Replace(body, "note 1", "other", 1), 409, "batch_reused")
	shape := func(id int, props string) string {
		return fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(id),
			op("create", 30, `,"type":"shape","x":0,"y":0,"w":50,"h":50,"z":"a","props":`+props))
	}
	r.send(guest, "apply", shape(801, `{"kind":"rect","color":"red"}`), 200, "")
	r.send(guest, "apply", shape(801, `{ "color":"red", "kind":"rect" }`), 200, "")
	r.send(guest, "apply", shape(801, `{"kind":"rect","color":"blue"}`), 409, "batch_reused")
	// The id belongs to its actor: someone else's use of it is their own batch.
	r.send(fac, "apply", fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(800), noteOp(2)), 200, "")

	// Past the route's own check, the transaction refuses an actor whose link
	// is dead before it looks for a receipt.
	pool := r.pool
	sess, err := (&store.Sessions{Pool: pool}).ByID(t.Context(), r.id)
	if err != nil {
		t.Fatal(err)
	}
	var guestID string
	if err := pool.QueryRow(t.Context(), "update session_links set revoked_at = now() where session_id = $1 returning (select id::text from users where link_id = session_links.id)", r.id).Scan(&guestID); err != nil {
		t.Fatal(err)
	}
	unlimited := func(string, string) (string, time.Duration) { return "", 0 }
	w := httptest.NewRecorder()
	board.Kind(true, unlimited).Actions["apply"].Do(w, httptest.NewRequest("POST", "/", strings.NewReader(body)), session.ActionCtx{
		Pool: pool, Session: sess, UserID: guestID,
		Broadcast: func(context.Context, string) { t.Error("a refused batch was broadcast") },
	})
	if w.Code != 403 || strings.Contains(w.Body.String(), "elements") {
		t.Fatalf("replay without access = %d %s, want 403 and no receipt", w.Code, w.Body)
	}
}

func TestBoardCaps(t *testing.T) {
	r, fac, guest := newBoard(t, "Board caps")
	notes := func(from, count int) []string {
		out := make([]string, count)
		for i := range out {
			out[i] = noteOp(from + i)
		}
		return out
	}
	r.apply(guest, 200, "", notes(1000, 50)...)
	r.apply(guest, 409, "full", noteOp(1)) // 50 per author
	r.apply(guest, 200, "", op("delete", 1000, ``), noteOp(2))

	// A second holder of the same link shares its 75.
	pool := r.pool
	var other string
	if err := pool.QueryRow(t.Context(), `insert into users (name, link_id)
		select 'Other', id from session_links where session_id = $1 returning id::text`, r.id).Scan(&other); err != nil {
		t.Fatal(err)
	}
	seed := func(author string, from, count int) {
		t.Helper()
		if _, err := pool.Exec(t.Context(), `insert into board_elements
			(session_id, id, type, author_id, link_id, x, y, w, h, z, props, changed_version)
			select $1, ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'note', u.id, u.link_id, 0, 0, 50, 50, 'a', '{"color":"red"}', 1
			from users u, generate_series($3::int, $3::int + $4::int - 1) n where u.id = $2`, r.id, author, from, count); err != nil {
			t.Fatal(err)
		}
	}
	seed(other, 2000, 25)
	if _, err := pool.Exec(t.Context(), "delete from board_elements where session_id = $1 and id = any($2::uuid[])",
		r.id, []string{boardID(1001), boardID(1002)}); err != nil {
		t.Fatal(err)
	}
	r.apply(guest, 409, "full", notes(3000, 3)...) // 48 of their own, 73 on the link
	r.apply(guest, 200, "", notes(3000, 2)...)
	if out := r.apply(guest, 409, "full", noteOp(3)); out["op"] != 0.0 {
		t.Fatalf("refusal = %v", out)
	}

	// 150 for the board, whoever asks.
	_, body := doJSON(t, r.srv, "GET", "/api/me", "", signup(t, r.srv, "Filler"))
	seed(body["id"].(string), 4000, 74)
	r.apply(fac, 200, "", noteOp(4))
	r.apply(fac, 409, "full", noteOp(5))
}

// The link cap on its own: neither the author nor the board is near its cap.
func TestBoardLinkCap(t *testing.T) {
	r, fac, guest := newBoard(t, "Board link cap")
	if _, err := r.pool.Exec(t.Context(), `
		with other as (insert into users (name, link_id) select 'Other', id from session_links where session_id = $1 returning id, link_id)
		insert into board_elements (session_id, id, type, author_id, link_id, x, y, w, h, z, props, changed_version)
		select $1, gen_random_uuid(), 'note', id, link_id, 0, 0, 50, 50, 'a', '{"color":"red"}', 1 from other, generate_series(1, 74)`, r.id); err != nil {
		t.Fatal(err)
	}
	r.apply(guest, 200, "", noteOp(1))
	r.apply(guest, 409, "full", noteOp(2))
	r.apply(fac, 200, "", noteOp(2))
}

func TestBoardRateBuckets(t *testing.T) {
	var l boardLimiter
	t0 := time.Unix(1000, 0)
	for _, user := range []string{"a", "b"} {
		for i := range 30 {
			if name, _ := l.allowAt("s", user, t0); name != "" {
				t.Fatalf("batch %d of %s's burst refused by %s", i+1, user, name)
			}
		}
		if user == "a" {
			if name, wait := l.allowAt("s", "a", t0); name != "user" || wait != 100*time.Millisecond {
				t.Fatalf("31st batch = %q after %v, want user after 100ms", name, wait)
			}
		}
	}
	if name, wait := l.allowAt("s", "c", t0); name != "room" || wait > 17*time.Millisecond {
		t.Fatalf("61st batch in the room = %q after %v, want room within 17ms", name, wait)
	}
	if name, _ := l.allowAt("s2", "a", t0); name != "" {
		t.Fatalf("another room was refused: %s", name)
	}

	r, fac, _ := newBoard(t, "Board rate")
	for range 300 {
		resp, out := doJSON(t, r.srv, "POST", "/api/sessions/"+r.id+"/actions/apply", `{}`, fac)
		if resp.StatusCode == http.StatusTooManyRequests {
			if out["limit"] != "user" || resp.Header.Get("Retry-After") != "1" {
				t.Fatalf("429 = %v, Retry-After %q", out, resp.Header.Get("Retry-After"))
			}
			return
		}
	}
	t.Fatal("300 batches in a row were never refused")
}

func TestBoardGuestSeesDepartedAuthorsRedacted(t *testing.T) {
	r, fac, guest := newBoard(t, "Board guests")
	mal := signup(t, r.srv, "Mal")
	var passcode string
	if err := r.pool.QueryRow(t.Context(), "select passcode from spaces where slug = 'board-guests'").Scan(&passcode); err != nil {
		t.Fatal(err)
	}
	if resp := joinSpace(t, r.srv, "board-guests", mal, passcode); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("join: %d", resp.StatusCode)
	}
	r.apply(fac, 200, "", noteOp(1))
	r.apply(guest, 200, "", noteOp(2))
	r.apply(mal, 200, "", noteOp(3)) // never opened the room, so on no guest's roster
	authors := func(who *http.Cookie) (out [3]bool) {
		_, st := r.read(who)
		for i, e := range st.Elements {
			out[i] = e.AuthorID != ""
		}
		return out
	}
	if got := authors(guest); got != [3]bool{true, true, false} {
		t.Fatalf("guest sees authors %v, want the facilitator and itself only", got)
	}
	if got := authors(fac); got != [3]bool{true, true, true} {
		t.Fatalf("member sees authors %v, want all", got)
	}
}

func TestBoardSwitchOff(t *testing.T) {
	r, fac, _ := newBoard(t, "Board switch")
	r.apply(fac, 200, "", noteOp(1))
	kinds := func() string {
		_, out := doJSON(t, r.srv, "GET", "/api/orgs/default/spaces/board-switch", "", fac)
		raw, _ := json.Marshal([]any{out["kinds"], out["kindOptions"]})
		return string(raw)
	}
	if !strings.Contains(kinds(), board.Name) {
		t.Fatalf("whiteboards on, but not offered: %s", kinds())
	}

	r.srv = testServerWith(t, r.pool, Options{AllowedOrigin: testOrigin})
	if k := kinds(); strings.Contains(k, board.Name) || !strings.Contains(k, "poker") {
		t.Fatalf("whiteboards off, offered kinds are %s", k)
	}
	if resp, out := createSession(t, r.srv, "board-switch", board.Name, "New", fac); resp.StatusCode != 400 {
		t.Fatalf("creating a board while off: %d %v", resp.StatusCode, out)
	}
	r.apply(fac, 403, "disabled", noteOp(2))
	r.send(fac, "freeze", `{}`, 403, "disabled")
	if _, st := r.read(fac); len(st.Elements) != 1 || st.Elements[0].Text != "note 1" {
		t.Fatalf("an existing board is not readable while off: %+v", st)
	}
}

func TestCursorRateBuckets(t *testing.T) {
	var l cursorLimiter
	t0 := time.Unix(1000, 0)
	allowed := 0
	for i := range 2000 { // ten seconds at 200 Hz
		if l.allowAt("s", "a", t0.Add(time.Duration(i)*5*time.Millisecond)) {
			allowed++
		}
	}
	if allowed < 200 || allowed > 204 {
		t.Fatalf("%d frames in 10s, want 20 a second after a burst of 4", allowed)
	}
	allowed = 0
	for user := range 50 {
		if l.allowAt("s2", fmt.Sprint(user), t0) {
			allowed++
		}
	}
	if allowed != 40 {
		t.Fatalf("the room took %d frames at once, want 40", allowed)
	}
}

// The router is what gives the hub its cursor budgets.
func TestCursorBurstIsLimitedOverTheSocket(t *testing.T) {
	handler := Router(testPool(t), Options{AllowedOrigin: testOrigin, WhiteboardEnabled: true, Context: testContext(t)})
	allow := handler.hub.AllowCursor
	if allow == nil {
		t.Fatal("the hub has no cursor limiter")
	}
	var admitted, refused atomic.Int32
	handler.hub.AllowCursor = func(sessionID, userID string) bool {
		ok := allow(sessionID, userID)
		if ok {
			admitted.Add(1)
		} else {
			refused.Add(1)
		}
		return ok
	}
	srv := httptest.NewServer(handler)
	t.Cleanup(func() { handler.Shutdown(); srv.Close() })
	fac, id, _ := mintAndRedeemKind(t, srv, "Cursor burst", board.Name)
	ws, _, err := dialWS(t, srv, id, fac, testOrigin)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	for range 2 { // the initial frame, then the snapshot that opens the room
		if _, ok := readEnvelope(t, ws, 10*time.Second); !ok {
			t.Fatal("no envelope")
		}
	}
	const burst = 200
	began := time.Now()
	for i := range burst {
		if err := ws.WriteMessage(websocket.TextMessage, fmt.Appendf(nil, `{"cursor":{"x":%d,"y":0}}`, i)); err != nil {
			t.Fatal(err)
		}
	}
	for deadline := time.Now().Add(10 * time.Second); admitted.Load()+refused.Load() < burst; time.Sleep(time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("only %d of %d frames were counted", admitted.Load()+refused.Load(), burst)
		}
	}
	if most := 5 + int32(time.Since(began)/(time.Second/20)); admitted.Load() < 4 || admitted.Load() > most {
		t.Fatalf("%d of %d frames were admitted, want 4 to %d", admitted.Load(), burst, most)
	}
}

func TestCursorsOpen(t *testing.T) {
	for state, want := range map[string]bool{
		`{"endedAt":null,"state":{"frozen":false}}`:                   true,
		`{"endedAt":null,"state":{"frozen":true}}`:                    false,
		`{"endedAt":"2026-01-02T03:04:05Z","state":{"frozen":false}}`: false,
		`{"endedAt":null,"state":{}}`:                                 false,
		`{"endedAt":null,"state":null}`:                               false,
		`x`:                                                           false,
	} {
		if got := cursorsOpen([]byte(state)); got != want {
			t.Errorf("cursorsOpen(%s) = %t, want %t", state, got, want)
		}
	}
}

// A cursor is a message type, not a route, so the link-guest and embedded route
// tables never see it. This is its classification: all three may send.
func TestCursorPrincipals(t *testing.T) {
	srv := testServerWith(t, testPool(t), Options{AllowedOrigin: testOrigin, WhiteboardEnabled: true, EmbedProviders: []EmbedProvider{testMeet}})
	fac, id, guest := mintAndRedeemKind(t, srv, "Cursors", board.Name)
	token := embedToken(t, srv, fac)
	dial := func(who *http.Cookie) *websocket.Conn {
		ws, _, err := dialWS(t, srv, id, who, testOrigin)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { ws.Close() })
		return ws
	}
	member, link := dial(fac), dial(guest)
	d := websocket.Dialer{Subprotocols: []string{embedWSProtocol, token}}
	embedded, _, err := d.Dial("ws"+strings.TrimPrefix(srv.URL, "http")+"/ws?session="+id, http.Header{"Origin": {testOrigin}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { embedded.Close() })
	me := func(who *http.Cookie) string {
		_, out := doJSON(t, srv, "GET", "/api/me", "", who)
		userID, _ := out["id"].(string)
		return userID
	}
	send := func(ws *websocket.Conn, x int) {
		t.Helper()
		if err := ws.WriteMessage(websocket.TextMessage, fmt.Appendf(nil, `{"cursor":{"x":%d,"y":0}}`, x)); err != nil {
			t.Fatal(err)
		}
	}
	// next reads ws up to the first frame that done accepts.
	next := func(ws *websocket.Conn, what string, done func(map[string]any) bool) {
		t.Helper()
		for until := time.Now().Add(10 * time.Second); ; {
			frame, ok := readEnvelope(t, ws, time.Until(until))
			if !ok {
				t.Fatalf("no %s", what)
			}
			if done(frame) {
				return
			}
		}
	}
	has := func(frame map[string]any, userID string, x int) bool {
		list, _ := frame["cursors"].([]any)
		for _, c := range list {
			if c := c.(map[string]any); c["userId"] == userID && c["x"] == float64(x) {
				return true
			}
		}
		return false
	}
	frozen := func(want bool) func(map[string]any) bool {
		return func(frame map[string]any) bool {
			st, _ := frame["state"].(map[string]any)
			return st != nil && st["frozen"] == want
		}
	}

	// The snapshot that a join triggers opens the room, a little after the
	// initial frame.
	next(link, "initial frame", frozen(false))
	next(link, "snapshot after joining", frozen(false))
	for i, sender := range []struct {
		name, userID string
		ws, watcher  *websocket.Conn
	}{
		{"member", me(fac), member, link},
		{"link guest", me(guest), link, member},
		{"embedded", me(fac), embedded, link},
	} {
		if sender.userID == "" {
			t.Fatalf("no user id for the %s", sender.name)
		}
		send(sender.ws, i+1)
		next(sender.watcher, "cursor from the "+sender.name, func(f map[string]any) bool { return has(f, sender.userID, i+1) })
	}

	r := &boardRoom{t: t, srv: srv, id: id}
	r.send(fac, "freeze", "{}", 204, "")
	next(member, "frozen board", frozen(true))
	send(member, 99)
	// The pong says the server has dealt with that frame.
	member.SetPongHandler(func(string) error {
		r.send(fac, "unfreeze", "{}", 204, "")
		return nil
	})
	if err := member.WriteMessage(websocket.PingMessage, nil); err != nil {
		t.Fatal(err)
	}
	next(member, "unfrozen board", frozen(false))
	send(link, 5)
	next(embedded, "cursor after the freeze", func(f map[string]any) bool {
		if has(f, me(fac), 99) {
			t.Fatal("a frozen board relayed a cursor")
		}
		return has(f, me(guest), 5)
	})
}
