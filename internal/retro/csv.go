package retro

import (
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/lets-parley/parley/internal/retro/board"
	"github.com/lets-parley/parley/internal/session"
)

func exportCSV(env session.Envelope) ([][]string, error) {
	st, ok := env.State.(board.State)
	if !ok {
		return nil, fmt.Errorf("unexpected state type for retrospective export")
	}
	rows := [][]string{{
		"session_id", "session", "date", "ended_at", "stage", "revealed", "type", "item_id",
		"column", "group_id", "group_title", "text", "edited", "author", "up_votes", "down_votes",
		"net_votes", "stickers", "owner", "status", "source_ids",
	}}
	ended := ""
	if env.EndedAt != nil {
		ended = env.EndedAt.UTC().Format(time.RFC3339)
	}
	cell := session.SanitizeCell
	add := func(fields ...string) {
		row := []string{env.ID, cell(env.Title), st.CreatedAt.UTC().Format(time.DateOnly), ended, strconv.Itoa(st.Stage), strconv.FormatBool(st.Revealed)}
		rows = append(rows, append(row, fields...))
	}
	columns := make(map[string]string)
	for _, col := range st.Columns {
		columns[col.ID] = col.Title
	}
	groups := make(map[string]string)
	for _, group := range st.Groups {
		groups[group.ID] = group.Title
	}
	stickers := make(map[string][]string)
	for _, stamp := range st.Stamps {
		stickers[stamp.CardID] = append(stickers[stamp.CardID], stamp.Kind)
	}
	for _, note := range st.Cards {
		groupID := ""
		if note.GroupID != nil {
			groupID = *note.GroupID
		}
		add("note", note.ID, cell(columns[note.ColumnID]), groupID, cell(groups[groupID]),
			cell(note.Text), strconv.FormatBool(note.Edited), cell(note.AuthorName), strconv.Itoa(note.Up),
			strconv.Itoa(note.Down), strconv.Itoa(note.Up-note.Down), strings.Join(stickers[note.ID], "; "), "", "", "")
	}
	for _, item := range st.ActionItems {
		status := "open"
		if item.Done {
			status = "done"
		}
		add("action", item.ID, "", "", "", cell(item.Text), "", "", "", "", "", "",
			cell(item.Owner), status, strings.Join(item.SourceIDs, "; "))
	}
	if st.FromLastRetro != nil {
		for _, item := range *st.FromLastRetro {
			add("follow-up", item.ID, "", "", "", cell(item.Text), "", "", "", "", "", "",
				cell(item.Owner), item.Status, "")
		}
	}
	return rows, nil
}
