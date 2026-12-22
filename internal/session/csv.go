package session

import (
	"context"
	"errors"
	"fmt"
	"strings"
)

// CSVFunc renders a session's export rows from its WIRE envelope — never from
// raw storage — so anything redacted from the envelope is structurally absent
// from the export too.
type CSVFunc func(ctx context.Context, env Envelope) ([][]string, error)

var ErrNoCSV = errors.New("no export for session kind")

func (r *Registry) CSVRows(ctx context.Context, env Envelope) ([][]string, error) {
	k, ok := r.read()[env.Kind]
	if !ok || k.CSV == nil {
		return nil, fmt.Errorf("%w %q", ErrNoCSV, env.Kind)
	}
	return k.CSV(ctx, env)
}

// SanitizeCell neutralizes spreadsheet formula injection: a cell starting with
// = + - @ tab or CR gets a leading apostrophe.
func SanitizeCell(s string) string {
	if s == "" {
		return s
	}
	switch s[0] {
	case '=', '+', '-', '@', '\t', '\r':
		return "'" + s
	}
	return s
}

// SanitizeFilename keeps a conservative charset for Content-Disposition.
func SanitizeFilename(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		switch {
		case r >= 'a' && r <= 'z', r >= '0' && r <= '9':
			b.WriteRune(r)
		case r == ' ', r == '-', r == '_':
			b.WriteRune('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		out = "session"
	}
	return out
}
