package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync/atomic"

	"github.com/lets-parley/parley/internal/session"
)

// exportCSV renders a plugin kind's export from the WIRE envelope. The kind's
// StateFunc is already the client-safe projection, so this cannot invent
// fields the guest did not put on the envelope.
func exportCSV(env session.Envelope) ([][]string, error) {
	state, err := stateObject(env.State)
	if err != nil {
		return nil, err
	}
	keys := make([]string, 0, len(state))
	for k := range state {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	header := []string{"id", "kind", "title", "phase"}
	for _, k := range keys {
		header = append(header, session.SanitizeCell(k))
	}
	row := []string{
		session.SanitizeCell(env.ID),
		session.SanitizeCell(env.Kind),
		session.SanitizeCell(env.Title),
		session.SanitizeCell(env.Phase),
	}
	for _, k := range keys {
		row = append(row, session.SanitizeCell(cellString(state[k])))
	}
	return [][]string{header, row}, nil
}

func stateObject(v any) (map[string]any, error) {
	switch t := v.(type) {
	case nil:
		return map[string]any{}, nil
	case map[string]any:
		return t, nil
	case json.RawMessage:
		if len(t) == 0 {
			return map[string]any{}, nil
		}
		var m map[string]any
		if err := json.Unmarshal(t, &m); err != nil {
			return map[string]any{"state": json.RawMessage(t)}, nil
		}
		return m, nil
	default:
		raw, err := json.Marshal(t)
		if err != nil {
			return nil, fmt.Errorf("reading plugin export state: %w", err)
		}
		return stateObject(json.RawMessage(raw))
	}
}

func cellString(v any) string {
	if v == nil {
		return ""
	}
	if s, ok := v.(string); ok {
		return s
	}
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprint(v)
	}
	return string(b)
}

const ExportCSV = "export_csv"

var errNoGuestCSV = errors.New("plugin has no CSV hook")

func (h *Host) exportCSV(ctx context.Context, installID string, env session.Envelope) ([][]string, error) {
	var missing *string
	if probe, _ := ctx.Value(csvProjectionKey{}).(*csvProjection); probe != nil {
		missing = probe.missing.Load()
	}
	if h.Bundles == nil || (missing != nil && *missing == installID) {
		return exportCSV(env)
	}
	state := env.State
	if projected, ok := state.(spaceMemberState); ok {
		state = projected.Public
	}
	input, err := json.Marshal(map[string]any{"kind": env.Kind, "state": state})
	if err != nil {
		return nil, fmt.Errorf("encoding CSV projection: %w", err)
	}
	out, err := h.Call(ctx, installID, ExportCSV, input, ModeSync)
	if errors.Is(err, errNoGuestCSV) {
		return exportCSV(env)
	}
	if err != nil {
		return nil, err
	}
	return guestRows(out)
}

func guestRows(out []byte) ([][]string, error) {
	if len(out) > 1<<20 {
		return nil, errors.New("plugin CSV exceeds 1 MiB")
	}
	var rows [][]any
	if err := json.Unmarshal(out, &rows); err != nil {
		return nil, fmt.Errorf("reading plugin CSV: %w", err)
	}
	if len(rows) == 0 || len(rows) > 4096 || len(rows[0]) == 0 || len(rows[0]) > 64 {
		return nil, errors.New("invalid plugin CSV dimensions")
	}
	result := make([][]string, len(rows))
	for i, row := range rows {
		if len(row) != len(rows[0]) {
			return nil, errors.New("uneven plugin CSV rows")
		}
		result[i] = make([]string, len(row))
		for j, v := range row {
			s, ok := v.(string)
			if !ok || len(s) > 16384 {
				return nil, errors.New("invalid plugin CSV cell")
			}
			result[i][j] = session.SanitizeCell(s)
		}
	}
	return result, nil
}

type csvProjectionKey struct{}
type csvProjection struct{ missing atomic.Pointer[string] }

// WithCSVProjection carries hook availability from one export's state build
// to its renderer, even if the compiled module is evicted between them.
func WithCSVProjection(ctx context.Context) context.Context {
	return context.WithValue(ctx, csvProjectionKey{}, new(csvProjection))
}
