package api

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/jackc/pgx/v5"
)

// matchTracer counts the statements whose text contains needle.
type matchTracer struct {
	mu     sync.Mutex
	needle string
	n      int
}

func (m *matchTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	m.mu.Lock()
	if strings.Contains(d.SQL, m.needle) {
		m.n++
	}
	m.mu.Unlock()
	return ctx
}

func (m *matchTracer) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func (m *matchTracer) count(needle string) int {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := m.n
	m.n, m.needle = 0, needle
	return n
}

// The roster reads each person's throw opt-out in the roster query, and a throw
// reads the thrower's seat and the target together in one statement (#1346).
func TestEnvelopeAndThrowQueryCounts(t *testing.T) {
	tracer := &matchTracer{}
	srv := testServerWith(t, tracedTestPool(t, tracer), Options{AllowedOrigin: "http://example.test"})
	fac, member, id := setupSession(t, srv, "Throw Count Space")
	liveSeat(t, srv, id, member)
	liveSeat(t, srv, id, fac)
	facID := userID(t, srv, fac)

	tracer.count("session_participants")
	doJSON(t, srv, "GET", "/api/sessions/"+id, "", member)
	if n := tracer.count("from session_presence pr"); n != 1 {
		t.Errorf("an envelope read session_participants in %d statements, want 1", n)
	}
	if code, _, body := throwReq(t, srv, "POST", "/api/sessions/"+id+"/emote", `{"emote":"heart","to":"`+facID+`"}`, member); code != http.StatusNoContent {
		t.Fatalf("throw = %d %s", code, body)
	}
	if n := tracer.count(""); n != 1 {
		t.Errorf("a throw read presence in %d statements, want 1", n)
	}
}
