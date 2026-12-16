package board

import (
	"math"
	"slices"
	"strings"
)

func position(f fields) (float64, float64, error) {
	if f.X == nil || f.Y == nil {
		return 0, 0, ErrInvalid
	}
	x, y := *f.X, *f.Y
	if x < 0 || x > 1 || y < 0 || y > 1 {
		return 0, 0, ErrInvalid
	}
	return math.Round(x*1000) / 1000, math.Round(y*1000) / 1000, nil
}

func (b *Board) stamp(cardID, user string, f fields) error {
	kind := f.Kind
	switch strings.TrimPrefix(kind, "p-") {
	case "me-too", "thanks", "idea", "quick-win", "chat", "blocker", "laugh":
	default:
		return ErrInvalid
	}
	x, y, err := position(f)
	if err != nil {
		return err
	}
	rot := f.Rot
	rot = math.Floor(max(-12, min(12, rot))*10+0.5) / 10
	onCard, personal, both := 0, 0, 0
	for _, s := range b.Stamps {
		if s.By == user {
			personal++
		}
		if s.CardID == cardID {
			onCard++
			if s.By == user {
				both++
			}
		}
	}
	if len(b.Stamps) >= maxStamps || onCard >= maxStampsPerCard || personal >= maxPersonalStamps || both >= maxPersonalStampsPerCard {
		return ErrConflict
	}
	view := StampView{b.takeID("s"), cardID, kind, x, y, rot}
	b.Stamps = append(b.Stamps, Stamp{view, user})
	return nil
}

func (b *Board) changeStamp(action, user string, f fields) error {
	at := slices.IndexFunc(b.Stamps, func(s Stamp) bool { return s.ID == f.StampID })
	if at < 0 {
		return ErrNotFound
	}
	s := b.Stamps[at]
	if action != "moderate-stamp" && s.By != user {
		return ErrForbidden
	}
	if action == "remove-stamp" || action == "moderate-stamp" && f.Remove {
		b.Stamps = slices.Delete(b.Stamps, at, at+1)
		return nil
	}
	x, y, err := position(f)
	if err != nil {
		return err
	}
	s.X, s.Y = x, y
	b.Stamps = append(slices.Delete(b.Stamps, at, at+1), s)
	return nil
}
