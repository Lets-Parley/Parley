package standup

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A 500 with no log line is an outage nobody sees. A client that hung up is
// not a server fault, so it stays below ERROR.
func TestWriteMutationErrorLogsServerFaults(t *testing.T) {
	canceled, cancel := context.WithCancel(context.Background())
	cancel()

	for name, tc := range map[string]struct {
		ctx   context.Context
		err   error
		level string
	}{
		"server fault":     {context.Background(), errors.New("boom"), "level=ERROR"},
		"client went away": {canceled, context.Canceled, "level=DEBUG"},
	} {
		t.Run(name, func(t *testing.T) {
			var logs bytes.Buffer
			prev := slog.Default()
			slog.SetDefault(slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug})))
			t.Cleanup(func() { slog.SetDefault(prev) })

			rec := httptest.NewRecorder()
			writeMutationError(tc.ctx, rec, tc.err, "could not save your update")

			if rec.Code != http.StatusInternalServerError {
				t.Fatalf("status = %d, want 500", rec.Code)
			}
			if !strings.Contains(logs.String(), tc.level+` msg="could not save your update"`) {
				t.Fatalf("want a %s record, got %q", tc.level, logs.String())
			}
		})
	}
}
