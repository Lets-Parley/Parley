package board

import (
	"context"
	"encoding/json"
	"fmt"
	"strconv"

	"github.com/lets-parley/parley/internal/session"
)

// exportCSV reads the wire state, which has no deleted elements in it.
func exportCSV(_ context.Context, env session.Envelope) ([][]string, error) {
	st, ok := env.State.(State)
	if !ok {
		return nil, fmt.Errorf("unexpected state type for whiteboard export")
	}
	names := map[string]string{}
	for _, p := range env.Participants {
		names[p.UserID] = p.Name
	}
	num := func(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }
	rows := [][]string{{"id", "type", "text", "author", "x", "y", "w", "h", "props", "parent_id", "source_id", "target_id"}}
	for _, e := range st.Elements {
		props, err := json.Marshal(e.Props)
		if err != nil {
			return nil, err
		}
		row := []string{e.ID, e.Type, e.Text, names[e.AuthorID], num(e.X), num(e.Y), num(e.W), num(e.H),
			string(props), e.ParentID, e.SourceID, e.TargetID}
		for i, cell := range row {
			row[i] = session.SanitizeCell(cell)
		}
		rows = append(rows, row)
	}
	return rows, nil
}
