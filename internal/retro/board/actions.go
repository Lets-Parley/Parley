package board

import (
	"slices"
	"unicode/utf16"
)

type ActionItem struct {
	ID        string   `json:"id"`
	Text      string   `json:"text"`
	Owner     string   `json:"owner"`
	Done      bool     `json:"done"`
	SourceIDs []string `json:"sourceIds"`
}

type Origin struct {
	Session  string `json:"session"`
	ActionID string `json:"actionId"`
}

type FollowUp struct {
	ID     string `json:"id"`
	FromID string `json:"fromId"`
	Text   string `json:"text"`
	Owner  string `json:"owner"`
	Origin Origin `json:"origin"`
	Status string `json:"status"`
}

func (b *Board) sources() map[string]bool {
	known := map[string]bool{}
	for _, c := range b.Cards {
		known[c.ID] = true
		if c.GroupID != "" {
			known[c.GroupID] = true
		}
	}
	return known
}

func (b *Board) addAction(f fields) error {
	text, err := clean(f.Text, maxText, false)
	if err != nil {
		return err
	}
	name, err := owner(f.Owner)
	if err != nil {
		return err
	}
	if len(b.ActionItems) >= maxActions {
		return ErrConflict
	}
	known := b.sources()
	ids := f.SourceIDs
	sources := []string{}
	for _, id := range ids[:min(len(ids), maxSources)] {
		if known[id] && !slices.Contains(sources, id) {
			sources = append(sources, id)
		}
	}
	b.ActionItems = append(b.ActionItems, ActionItem{ID: b.takeID("a"), Text: text, Owner: name, SourceIDs: sources})
	return nil
}

func (b *Board) changeAction(action string, f fields) error {
	i := slices.IndexFunc(b.ActionItems, func(a ActionItem) bool { return a.ID == f.ActionID })
	if i < 0 {
		return ErrNotFound
	}
	a := &b.ActionItems[i]
	switch action {
	case "delete-action":
		b.ActionItems = slices.Delete(b.ActionItems, i, i+1)
	case "set-action-done":
		if f.Done == nil {
			return ErrInvalid
		}
		a.Done = *f.Done
	case "set-owner":
		name, err := owner(f.Owner)
		if err != nil {
			return err
		}
		a.Owner = name
	case "link-action":
		id := f.SourceID
		if !b.sources()[id] {
			return ErrNotFound
		}
		if f.Linked == nil {
			return ErrInvalid
		}
		at := slices.Index(a.SourceIDs, id)
		if *f.Linked && at < 0 {
			if len(a.SourceIDs) >= maxSources {
				return ErrConflict
			}
			a.SourceIDs = append(a.SourceIDs, id)
		} else if !*f.Linked && at >= 0 {
			a.SourceIDs = slices.Delete(a.SourceIDs, at, at+1)
		}
	}
	return nil
}

// Open returns offers for the next retro. A carried action gets a new local
// ID on each hop, but retains its first session and action as its origin.
func (b *Board) Open(sessionID string) []FollowUp {
	var open []FollowUp
	for _, f := range b.FollowUps {
		if f.Status == "carry" {
			open = append(open, f)
		}
	}
	for _, a := range b.ActionItems {
		if !a.Done {
			open = append(open, FollowUp{ID: a.ID, Text: a.Text, Owner: a.Owner, Origin: Origin{sessionID, a.ID}})
		}
	}
	return open
}

func (b *Board) answer(f fields, offered []FollowUp) error {
	id := f.ActionID
	status := f.Status
	if id == "" || len(utf16.Encode([]rune(id))) > 40 || status != "carry" && status != "done" {
		return ErrInvalid
	}
	existing := -1
	carried := 0
	for i, row := range b.FollowUps {
		if row.FromID == id {
			if row.Status == status {
				return nil
			}
			existing = i
		}
		if row.Status == "carry" {
			carried++
		}
	}
	if status == "carry" && carried >= maxActions {
		return ErrConflict
	}
	if existing >= 0 {
		b.FollowUps[existing].Status = status
		return nil
	}
	if len(b.FollowUps) >= 2*maxActions {
		return ErrConflict
	}
	for _, item := range offered {
		if item.ID != id {
			continue
		}
		text, err := clean(item.Text, maxText, false)
		if err != nil {
			return err
		}
		name, err := owner(item.Owner)
		if err != nil {
			return err
		}
		b.FollowUps = append(b.FollowUps, FollowUp{ID: b.takeID("a"), FromID: id, Text: text, Owner: name, Origin: item.Origin, Status: status})
		return nil
	}
	return ErrNotFound
}
