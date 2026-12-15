package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tetratelabs/wabin/binary"
	"github.com/tetratelabs/wabin/wasm"

	"github.com/lets-parley/parley/internal/principal"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

func TestPluginHistoryLinksAtMostOneSameSpaceSuccessor(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	room := newRaceRoom(t, pool)
	var otherSpaceID string
	if err := pool.QueryRow(ctx, `insert into spaces (org_id, slug, name) values ($1, $2, 'Other space') returning id`, testOrgID, "other-"+randomSuffix(t)).Scan(&otherSpaceID); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, err := pool.Exec(context.Background(), "delete from spaces where id = $1", otherSpaceID)
		if err != nil {
			t.Error(err)
		}
	})
	host := NewHost(&Store{Pool: pool}, HostConfig{})
	sessions := &store.Sessions{Pool: pool}
	create := func(space string) (store.Session, error) {
		return sessions.Create(ctx, space, room.kind, "Retro", []byte("{}"), room.userID, 10)
	}
	end := func(space string) store.Session {
		t.Helper()
		sess, err := create(space)
		if err != nil {
			t.Fatal(err)
		}
		if err := sessions.SetEnded(ctx, sess.ID, room.userID, true); err != nil {
			t.Fatal(err)
		}
		return sess
	}
	_ = end(room.spaceID)
	prior := end(room.spaceID)
	_ = end(otherSpaceID) // More recent, but in a different space.
	if _, err := pool.Exec(ctx, "insert into plugin_grants (install_id, capability) values ($1, $2)", room.install.ID, CapabilitySessionHistory); err != nil {
		t.Fatal(err)
	}

	var created [2]store.Session
	var errs [2]error
	var wg sync.WaitGroup
	start := make(chan struct{})
	for i := range created {
		wg.Go(func() {
			<-start
			created[i], errs[i] = create(room.spaceID)
		})
	}
	close(start)
	wg.Wait()
	var winner store.Session
	for i, sess := range created {
		if errs[i] != nil {
			t.Fatal(errs[i])
		}
		history, err := host.roomHistory(ctx, room.install.ID, sess)
		if err != nil || history == nil {
			t.Fatalf("room %s history = %+v, %v", sess.ID, history, err)
		}
		if history.PreviousSession == "" {
			continue
		}
		if history.PreviousSession != prior.ID || winner.ID != "" {
			t.Fatalf("room %s has predecessor %s, want at most one claim to %s", sess.ID, history.PreviousSession, prior.ID)
		}
		winner = sess
	}
	if winner.ID == "" {
		t.Fatal("neither successor got the latest same-space predecessor")
	}

	// Even with the expected install and a linked room ID, the query
	// requires the predecessor to belong to the current room's space.
	fake := winner
	fake.SpaceID = otherSpaceID
	history, err := host.roomHistory(ctx, room.install.ID, fake)
	if err != nil || history == nil || history.PreviousSession != "" {
		t.Fatalf("foreign-space history = %+v, %v", history, err)
	}

	var foreignOrg, foreignSpace string
	label := "history-" + randomSuffix(t)
	if err := pool.QueryRow(ctx, `insert into orgs (slug, name, claim_value) values ($1, 'Other org', $1) returning id`, label).Scan(&foreignOrg); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		for _, statement := range []string{"delete from spaces where org_id = $1", "delete from orgs where id = $1"} {
			if _, err := pool.Exec(context.Background(), statement, foreignOrg); err != nil {
				t.Error(err)
			}
		}
	})
	if err := pool.QueryRow(ctx, `insert into spaces (org_id, slug, name) values ($1, $2, 'Foreign space') returning id`, foreignOrg, label).Scan(&foreignSpace); err != nil {
		t.Fatal(err)
	}
	fake.SpaceID = foreignSpace
	history, err = host.roomHistory(ctx, room.install.ID, fake)
	if err != nil || history != nil {
		t.Fatalf("foreign-org history = %+v, %v", history, err)
	}
	if _, err := create(foreignSpace); !errors.Is(err, store.ErrKindElsewhere) {
		t.Fatalf("created the plugin's room in a foreign org: %v", err)
	}

	// A successor that is deleted does not let a later room claim the
	// same history again.
	if _, err := pool.Exec(ctx, "delete from sessions where id = $1", winner.ID); err != nil {
		t.Fatal(err)
	}
	later, err := create(room.spaceID)
	if err != nil {
		t.Fatal(err)
	}
	history, err = host.roomHistory(ctx, room.install.ID, later)
	if err != nil || history == nil || history.PreviousSession != "" {
		t.Fatalf("reused predecessor after deleting the successor: %+v, %v", history, err)
	}

	// Another live grant must not stand in for the revoked one.
	if _, err := pool.Exec(ctx, "insert into plugin_grants (install_id, capability) values ($1, $2)", room.install.ID, CapabilityKV); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.Exec(ctx, "delete from plugin_grants where install_id = $1 and capability = $2", room.install.ID, CapabilitySessionHistory); err != nil {
		t.Fatal(err)
	}
	history, err = host.roomHistory(ctx, room.install.ID, later)
	if err != nil || history != nil {
		t.Fatalf("revoked history = %+v, %v", history, err)
	}
}

func TestPluginHistoryRedactsLinkGuestEnvelope(t *testing.T) {
	const public = `{"room":"current"}`
	const member = `{"room":"current","previous":"earlier action"}`
	for _, tc := range []struct {
		name, historyReply, wantMember string
	}{
		{"recognized", `{"format":"space-member-state-v1","state":{"room":"from history hook"},"spaceMemberState":` + member + `}`, member},
		{"unwrapped", member, public},
		{"unknown format", `{"format":"new","spaceMemberState":` + member + `}`, public},
		{"missing projection", `{"format":"space-member-state-v1"}`, public},
		{"null projection", `{"format":"space-member-state-v1","spaceMemberState":null}`, public},
		{"empty reply", "", public},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pool := testPool(t)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			room := newRaceRoom(t, pool)
			if _, err := pool.Exec(ctx, "insert into plugin_grants (install_id, capability) values ($1, $2)", room.install.ID, CapabilitySessionHistory); err != nil {
				t.Fatal(err)
			}
			sessions := &store.Sessions{Pool: pool}
			prior, err := sessions.Create(ctx, room.spaceID, room.kind, "Prior", []byte("{}"), room.userID, 10)
			if err != nil {
				t.Fatal(err)
			}
			if err := sessions.SetEnded(ctx, prior.ID, room.userID, true); err != nil {
				t.Fatal(err)
			}
			current, err := sessions.Create(ctx, room.spaceID, room.kind, "Current", []byte("{}"), room.userID, 10)
			if err != nil {
				t.Fatal(err)
			}
			base, err := json.Marshal(map[string]any{
				"session":  current.ID,
				"kind":     current.Kind,
				"phase":    current.Phase,
				"config":   json.RawMessage(current.Config),
				"spaceKey": spaceKey(room.install.ID, current.SpaceID),
			})
			if err != nil {
				t.Fatal(err)
			}

			host := NewHost(&Store{Pool: pool}, HostConfig{})
			defer host.Close(context.Background())
			host.Bundles = bundles{room.install.Name + "@" + room.install.Version: guestHistoryReplies(ExportSessionState, len(base), public, tc.historyReply)}
			history, err := host.roomHistory(ctx, room.install.ID, current)
			if err != nil || history == nil || history.PreviousSession != prior.ID {
				t.Fatalf("fixture predecessor = %+v, %v", history, err)
			}
			execution, err := host.kindState(ctx, room.install.ID, current.Kind, current)
			if err != nil {
				t.Fatal(err)
			}
			env := session.Envelope{State: execution}
			memberJSON, err := json.Marshal(env.State)
			if err != nil || string(memberJSON) != tc.wantMember {
				t.Errorf("member projection = %s, %v, want %s", memberJSON, err, tc.wantMember)
			}
			guestJSON, err := json.Marshal(env.RedactForGuest("").State)
			if err != nil || string(guestJSON) != public {
				t.Fatalf("guest projection = %s, %v, want %s", guestJSON, err, public)
			}
		})
	}
}

// A link guest's action never carries spaceHistory, whatever its body claims.
// The fixture accepts only an input with no history and refuses any other.
func TestPluginHistoryNeverReachesALinkGuestAction(t *testing.T) {
	pool := testPool(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	room := newRaceRoom(t, pool)
	if _, err := pool.Exec(ctx, "insert into plugin_grants (install_id, capability) values ($1, $2)", room.install.ID, CapabilitySessionHistory); err != nil {
		t.Fatal(err)
	}
	sessions := &store.Sessions{Pool: pool}
	prior, err := sessions.Create(ctx, room.spaceID, room.kind, "Prior", []byte("{}"), room.userID, 10)
	if err != nil {
		t.Fatal(err)
	}
	if err := sessions.SetEnded(ctx, prior.ID, room.userID, true); err != nil {
		t.Fatal(err)
	}
	current, err := sessions.Create(ctx, room.spaceID, room.kind, "Current", []byte("{}"), room.userID, 10)
	if err != nil {
		t.Fatal(err)
	}
	const body = `{"spaceMember":true}`
	plain, err := json.Marshal(map[string]any{
		"session":  current.ID,
		"kind":     room.kind,
		"action":   "act",
		"user":     room.userID,
		"body":     json.RawMessage(body),
		"spaceKey": spaceKey(room.install.ID, current.SpaceID),
	})
	if err != nil {
		t.Fatal(err)
	}
	host := NewHost(&Store{Pool: pool}, HostConfig{})
	defer host.Close(context.Background())
	host.Bundles = bundles{room.install.Name + "@" + room.install.Version: guestHistoryReplies(ExportSessionAction, len(plain), "", `{"refused":"forbidden"}`)}
	st, err := host.Store.State(ctx, room.install.ID)
	if err != nil {
		t.Fatal(err)
	}
	kind := host.PluginKind(st, KindDef{Kind: room.kind, Actions: []ActionDef{{Name: "act", Verb: http.MethodPost}}})
	act := func(p principal.Principal) int {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(body))
		req = req.WithContext(principal.With(req.Context(), p))
		kind.Actions["act"].Do(w, req, session.ActionCtx{Session: current, UserID: room.userID, Broadcast: func(context.Context, string) {}})
		return w.Code
	}
	// The control: a member's action does carry history, so the fixture refuses it.
	if code := act(principal.Principal{UserID: room.userID}); code != http.StatusForbidden {
		t.Fatalf("member action = %d, want 403 from the history-bearing input", code)
	}
	if code := act(principal.Principal{UserID: room.userID, LinkSessionID: current.ID}); code != http.StatusNoContent {
		t.Fatalf("link guest action = %d, want 204: its input carried spaceHistory", code)
	}
}

// The ordinary projection is available only to a call whose input is the
// length of the known room input. Adding history switches the fixture's reply.
func guestHistoryReplies(export string, publicInputBytes int, public, history string) []byte {
	var b guestBuilder
	i64, i32 := wasm.ValueTypeI64, wasm.ValueTypeI32
	length := b.importFunc("extism:host/env", "input_length", nil, []wasm.ValueType{i64})
	alloc := b.importFunc("extism:host/env", "alloc", []wasm.ValueType{i64}, []wasm.ValueType{i64})
	storeU8 := b.importFunc("extism:host/env", "store_u8", []wasm.ValueType{i64, i32}, nil)
	outputSet := b.importFunc("extism:host/env", "output_set", []wasm.ValueType{i64, i64}, nil)
	emit := func(reply string) []byte {
		if reply == "" {
			return nil
		}
		body := append(i64Const(len(reply)), opCall, byte(alloc), opLocalSet, 0)
		body = append(body, storeBytes(storeU8, 0, reply)...)
		body = append(body, opLocalGet, 0)
		body = append(body, i64Const(len(reply))...)
		return append(body, opCall, byte(outputSet))
	}
	const opI64Eq, opIf, opElse = 0x51, 0x04, 0x05
	body := append([]byte{opCall, byte(length)}, i64Const(publicInputBytes)...)
	body = append(body, opI64Eq, opIf, blockTypeEmpty)
	body = append(body, emit(public)...)
	body = append(body, opElse)
	body = append(body, emit(history)...)
	body = append(body, opEnd)
	body = append(body, i32Const(0)...)
	b.types = append(b.types, &wasm.FunctionType{Results: []wasm.ValueType{i32}})
	return binary.EncodeModule(&wasm.Module{
		TypeSection:     b.types,
		ImportSection:   b.imports,
		FunctionSection: []wasm.Index{uint32(len(b.types) - 1)},
		ExportSection: []*wasm.Export{
			{Type: wasm.ExternTypeFunc, Name: export, Index: uint32(len(b.imports))},
		},
		CodeSection: []*wasm.Code{{LocalTypes: []wasm.ValueType{i64}, Body: append(body, opEnd)}},
	})
}
