package board

import (
	"cmp"
	"slices"
)

func (b *Board) hasColumn(id string) bool {
	return slices.ContainsFunc(b.Columns, func(c Column) bool { return c.ID == id })
}

func (b *Board) addCard(user string, f fields) error {
	if f.AuthorsHidden && b.Revealed {
		return ErrRevealed
	}
	col := f.ColumnID.Value
	if !b.hasColumn(col) {
		return ErrNotFound
	}
	text, err := clean(f.Text, maxText, false)
	if err != nil {
		return err
	}
	count := 0
	for _, c := range b.Cards {
		if c.AuthorID == user {
			count++
		}
	}
	if len(b.Cards) >= maxCards || count >= maxCardsPerAuthor {
		return ErrConflict
	}
	b.Cards = append(b.Cards, Card{ID: b.takeID("c"), ColumnID: col, Text: text, AuthorID: user, Votes: map[string]int{}})
	return nil
}

func (b *Board) changeCard(i int, action, user string, f fields) error {
	c := &b.Cards[i]
	switch action {
	case "stamp":
		return b.stamp(c.ID, user, f)
	case "vote":
		return b.vote(c, user, f)
	case "move-card":
		return b.moveCard(i, f)
	case "edit-card":
		if c.AuthorID != user {
			return ErrForbidden
		}
		text, err := clean(f.Text, maxText, false)
		if err != nil {
			return err
		}
		if c.Text == text {
			return nil
		}
		if f.AuthorsHidden && b.Revealed {
			return ErrRevealed
		}
		c.Text = text
		c.Edited = true
	case "delete-card", "moderate-card":
		if action == "delete-card" && c.AuthorID != user {
			return ErrForbidden
		}
		b.Stamps = slices.DeleteFunc(b.Stamps, func(s Stamp) bool { return s.CardID == c.ID })
		b.Cards = slices.Delete(b.Cards, i, i+1)
		b.prune()
	}
	return nil
}

func (b *Board) vote(c *Card, user string, f fields) error {
	v := f.Vote.Value
	if !f.Vote.Present {
		v = "up"
	}
	switch v {
	case "none":
		delete(c.Votes, user)
		return nil
	case "up", "down":
	default:
		return ErrInvalid
	}
	if _, exists := c.Votes[user]; !exists {
		total := 0
		for _, row := range b.Cards {
			total += len(row.Votes)
		}
		if total >= maxVotes {
			return ErrConflict
		}
	}
	c.Votes[user] = 1
	if v == "down" {
		c.Votes[user] = -1
	}
	return nil
}

func (b *Board) groupCards(f fields) error {
	ids := f.CardIDs
	if len(ids) > maxGrouping {
		return ErrInvalid
	}
	selected := map[string]bool{}
	for _, id := range ids {
		if !slices.ContainsFunc(b.Cards, func(c Card) bool { return c.ID == id }) {
			return ErrNotFound
		}
		selected[id] = true
	}
	if len(selected) < 2 {
		return ErrInvalid
	}
	col := ""
	kept := map[string]bool{}
	for _, c := range b.Cards {
		if selected[c.ID] {
			if col != "" && col != c.ColumnID {
				return ErrInvalid
			}
			col = c.ColumnID
		} else if c.GroupID != "" {
			kept[c.GroupID] = true
		}
	}
	name := f.Title
	if name == "" {
		name = "group"
	}
	title, err := clean(name, maxGroupTitle, false)
	if err != nil {
		return err
	}
	if len(kept) >= maxGroups {
		return ErrConflict
	}
	g := Group{b.takeID("g"), col, title}
	b.Groups = append(b.Groups, g)
	for i, c := range b.Cards {
		if selected[c.ID] {
			b.Cards[i].GroupID = g.ID
		}
	}
	b.prune()
	return nil
}

// Empty groups and their action links disappear together. Actions survive their last source.
func (b *Board) prune() {
	known := b.sources()
	b.Groups = slices.DeleteFunc(b.Groups, func(g Group) bool { return !known[g.ID] })
	for i, a := range b.ActionItems {
		b.ActionItems[i].SourceIDs = slices.DeleteFunc(a.SourceIDs, func(id string) bool { return !known[id] })
	}
}

func (b *Board) insertBefore(id string, cards ...Card) {
	at := slices.IndexFunc(b.Cards, func(c Card) bool { return id != "" && (c.ID == id || c.GroupID == id) })
	if at < 0 {
		at = len(b.Cards)
	}
	b.Cards = slices.Insert(b.Cards, at, cards...)
}

func (b *Board) moveCard(i int, f fields) error {
	c := b.Cards[i]
	lane := f.ColumnID.Present
	if lane {
		col := f.ColumnID.Value
		if !b.hasColumn(col) {
			return ErrNotFound
		}
		if col != c.ColumnID {
			c.GroupID = ""
		}
		c.ColumnID = col
	}
	if f.GroupID.Present {
		if f.GroupID.Null {
			c.GroupID = ""
		} else {
			at := slices.IndexFunc(b.Groups, func(g Group) bool { return g.ID == f.GroupID.Value })
			if at < 0 {
				return ErrNotFound
			}
			g := b.Groups[at]
			if lane && g.ColumnID != c.ColumnID {
				return ErrInvalid
			}
			c.GroupID, c.ColumnID = g.ID, g.ColumnID
		}
	}
	b.Cards = slices.Delete(b.Cards, i, i+1)
	b.insertBefore(f.BeforeID, c)
	b.prune()
	return nil
}

func (b *Board) moveGroup(f fields) error {
	id := f.GroupID.Value
	at := slices.IndexFunc(b.Groups, func(g Group) bool { return g.ID == id })
	if at < 0 {
		return ErrNotFound
	}
	g := &b.Groups[at]
	if f.ColumnID.Present {
		col := f.ColumnID.Value
		if !b.hasColumn(col) {
			return ErrNotFound
		}
		g.ColumnID = col
	}
	var moving []Card
	for _, c := range b.Cards {
		if c.GroupID == id {
			c.ColumnID = g.ColumnID
			moving = append(moving, c)
		}
	}
	b.Cards = slices.DeleteFunc(b.Cards, func(c Card) bool { return c.GroupID == id })
	b.insertBefore(f.BeforeID, moving...)
	return nil
}

type score struct{ up, down int }

func (c Card) score() score {
	var s score
	for _, v := range c.Votes {
		switch v {
		case 1:
			s.up++
		case -1:
			s.down++
		}
	}
	return s
}

func compare(a, b score) int {
	return cmp.Or(cmp.Compare(b.up-b.down, a.up-a.down), cmp.Compare(b.up, a.up))
}

// Rank groups and single cards together, filling only this column's original slots.
func (b *Board) orderByVotes(col string) error {
	if !b.hasColumn(col) {
		return ErrNotFound
	}
	type pile struct {
		total score
		cards []Card
	}
	var slots []int
	var piles []*pile
	groups := map[string]*pile{}
	for i, c := range b.Cards {
		if c.ColumnID != col {
			continue
		}
		slots = append(slots, i)
		p := groups[c.GroupID]
		if p == nil {
			p = &pile{}
			piles = append(piles, p)
			if c.GroupID != "" {
				groups[c.GroupID] = p
			}
		}
		p.cards = append(p.cards, c)
		s := c.score()
		p.total.up += s.up
		p.total.down += s.down
	}
	slices.SortStableFunc(piles, func(a, b *pile) int { return compare(a.total, b.total) })
	for _, p := range piles {
		slices.SortStableFunc(p.cards, func(a, b Card) int { return compare(a.score(), b.score()) })
		for _, c := range p.cards {
			b.Cards[slots[0]] = c
			slots = slots[1:]
		}
	}
	return nil
}
