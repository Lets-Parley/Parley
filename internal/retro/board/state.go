package board

import (
	"slices"
	"time"
)

type State struct {
	CreatedAt     time.Time       `json:"createdAt"`
	Revealed      bool            `json:"revealed"`
	Stage         int             `json:"stage"`
	Timer         *TimerView      `json:"timer"`
	Columns       []Column        `json:"columns"`
	Cards         []CardView      `json:"cards"`
	Groups        []Group         `json:"groups"`
	Stamps        []StampView     `json:"stamps"`
	ActionItems   []ActionItem    `json:"actionItems"`
	FromLastRetro *[]FollowUpView `json:"fromLastRetro,omitempty"`
}

type TimerView struct {
	Rev         int    `json:"rev"`
	Mode        string `json:"mode"`
	DurationMS  int64  `json:"durationMs"`
	RemainingMS int64  `json:"remainingMs"`
}

type CardView struct {
	ID         string  `json:"id"`
	ColumnID   string  `json:"columnId"`
	GroupID    *string `json:"groupId"`
	Text       string  `json:"text"`
	Edited     bool    `json:"edited,omitempty"`
	Up         int     `json:"up"`
	Down       int     `json:"down"`
	AuthorID   string  `json:"authorId,omitempty"`
	AuthorName string  `json:"authorName,omitempty"`
}

type StampView struct {
	ID     string  `json:"id"`
	CardID string  `json:"cardId"`
	Kind   string  `json:"kind"`
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Rot    float64 `json:"rot"`
}

type FollowUpView struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	Owner  string `json:"owner"`
	Status string `json:"status"`
}

func (b *Board) AuthorIDs() []string {
	var ids []string
	if b.Revealed {
		for _, c := range b.Cards {
			if c.AuthorID != "" && !slices.Contains(ids, c.AuthorID) {
				ids = append(ids, c.AuthorID)
			}
		}
	}
	return ids
}

func (b *Board) Project(now time.Time, member bool, names map[string]string, offered []FollowUp) State {
	s := State{
		Revealed: b.Revealed, Stage: b.Stage, Columns: b.Columns, Groups: b.Groups,
		ActionItems: b.ActionItems,
		Cards:       make([]CardView, len(b.Cards)),
		Stamps:      make([]StampView, len(b.Stamps)),
	}
	if t := b.Timer; t != nil {
		s.Timer = &TimerView{b.TimerRev, t.Mode, t.DurationMS, t.remaining(now.UnixMilli())}
	}
	for i, stamp := range b.Stamps {
		s.Stamps[i] = stamp.StampView
	}
	for i, c := range b.Cards {
		score := c.score()
		row := CardView{ID: c.ID, ColumnID: c.ColumnID, Text: c.Text, Edited: c.Edited, Up: score.up, Down: score.down}
		if c.GroupID != "" {
			row.GroupID = &c.GroupID
		}
		if b.Revealed {
			row.AuthorID = c.AuthorID
			row.AuthorName = names[c.AuthorID]
			if row.AuthorName == "" {
				row.AuthorName = "Former participant"
			}
		}
		s.Cards[i] = row
	}
	if member {
		rows := []FollowUpView{}
		saved := make(map[string]bool)
		for _, f := range b.FollowUps {
			saved[f.FromID] = true
			rows = append(rows, FollowUpView{f.FromID, f.Text, f.Owner, f.Status})
		}
		for _, f := range offered {
			if !saved[f.ID] {
				rows = append(rows, FollowUpView{f.ID, f.Text, f.Owner, "open"})
			}
		}
		s.FromLastRetro = &rows
	}
	return s
}

func (s State) ForGuest(seen func(string) bool) any {
	s.FromLastRetro = nil
	s.Cards = slices.Clone(s.Cards)
	for i, c := range s.Cards {
		if c.AuthorID == "" || !seen(c.AuthorID) {
			s.Cards[i].AuthorID = ""
			s.Cards[i].AuthorName = ""
		}
	}
	return s
}
