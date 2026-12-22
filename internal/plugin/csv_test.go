package plugin

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/tetratelabs/wabin/binary"
	"github.com/tetratelabs/wabin/wasm"

	"github.com/lets-parley/parley/internal/session"
)

func TestGuestCSV(t *testing.T) {
	guest := guestHistoryReplies("export_csv", len(`{"kind":"board","state":{"score":7}}`), `[["=heading","score"],["@name","7"]]`, "")
	h, in := hosted(t, guest, HostConfig{}, 1024)
	r := session.NewRegistry()
	if err := r.Register(h.PluginKind(State{Install: in}, KindDef{Kind: "board"})); err != nil {
		t.Fatal(err)
	}
	rows, err := r.CSVRows(t.Context(), session.Envelope{Kind: "board", Title: "private", State: spaceMemberState{Public: []byte(`{"score":7}`), Member: []byte(`{"history":"private"}`)}})
	if err != nil || len(rows) != 2 || rows[0][0] != "'=heading" || rows[1][0] != "'@name" || rows[1][1] != "7" {
		t.Fatalf("guest rows = %v, %v", rows, err)
	}
}

func asCSVGuest(t *testing.T, guest []byte) []byte {
	t.Helper()
	m, err := binary.DecodeModule(guest, wasm.CoreFeaturesV2)
	if err != nil {
		t.Fatal(err)
	}
	m.ExportSection[0].Name = ExportCSV
	return binary.EncodeModule(m)
}

func TestGuestCSVTimeout(t *testing.T) {
	h, in := hosted(t, asCSVGuest(t, guestHang()), HostConfig{CallTimeout: 300 * time.Millisecond}, 1024)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	if _, err := h.exportCSV(ctx, in.ID, session.Envelope{Kind: "board"}); !errors.Is(err, ErrCallTimeout) {
		t.Fatalf("guest timeout = %v", err)
	}
}

func TestGuestCSVNoHostAccess(t *testing.T) {
	h, in := hosted(t, asCSVGuest(t, guestCallsHost("parley_kv_get")), HostConfig{}, 1024, Grant{Capability: CapabilityKV})
	_, report, err := h.CallWithReport(t.Context(), in.ID, ExportCSV, []byte(`{"key":"test"}`), ModeSync)
	if err != nil || !report.Refused(ErrNotGranted) {
		t.Fatalf("expected denied KV access, got %v, %v", report, err)
	}
}

func TestGuestCSVFallback(t *testing.T) {
	env := session.Envelope{Kind: "board", Title: "=name"}
	h, in := hosted(t, guestNoop(), HostConfig{}, 1024)
	rows, err := h.exportCSV(t.Context(), in.ID, env)
	if err != nil || rows[1][2] != "'=name" {
		t.Fatalf("missing sanitized fallback: %v, %v", rows, err)
	}
	h, in = hosted(t, guestHistoryReplies(ExportCSV, 0, "", "invalid"), HostConfig{}, 1024)
	if _, err = h.exportCSV(t.Context(), in.ID, env); err == nil {
		t.Fatal("invalid custom output fell back to host rows")
	}
}

func TestGuestCSVLimits(t *testing.T) {
	for _, bad := range []string{
		`[]`, `[[]]`, `[["a"],[]]`, `[[null]]`, `[[42]]`,
		strings.Repeat(" ", 1<<20) + `[["a"]]`,
		"[" + strings.Repeat(`["a"],`, 4096) + `["a"]]`,
		"[[" + strings.Repeat(`"a",`, 64) + `"a"]]`,
		`[["` + strings.Repeat("a", 16385) + `"]]`,
	} {
		if _, err := guestRows([]byte(bad)); err == nil {
			t.Errorf("accepted invalid %d-byte reply", len(bad))
		}
	}
}

func TestGuestCSVFallbackNeedsNoSecondSlot(t *testing.T) {
	h, in := hosted(t, guestHistoryReplies(ExportSessionState, 0, "{}", ""), HostConfig{MaxConcurrentPerInstall: 1}, 1024)
	ctx := WithCSVProjection(t.Context())
	if _, err := h.Call(ctx, in.ID, ExportSessionState, nil, ModeSync); err != nil {
		t.Fatal(err)
	}
	if !h.acquire(in.ID) {
		t.Fatal("could not occupy the only slot")
	}
	defer h.release(in.ID)
	rows, err := h.exportCSV(ctx, in.ID, session.Envelope{Title: "=name"})
	if err != nil || rows[1][2] != "'=name" {
		t.Fatalf("missing sanitized fallback: %v, %v", rows, err)
	}
}
