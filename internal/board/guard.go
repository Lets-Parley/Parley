package board

import "slices"

// A guard covers every effect of an edit, including rows changed indirectly
// through membership or attached arrows.
type guard struct {
	Version  int64  `json:"version"`
	Elements []revs `json:"elements"`
	Regroup  []struct {
		SectionID string   `json:"sectionId"`
		IDs       []string `json:"ids"`
	} `json:"regroup,omitempty"`
}

func (g *guard) check(d *draft, before []row, version, evicted int64) error {
	stale := conflict("stale", "the affected elements have changed", -1)
	if g.Version < 1 || g.Version > version || len(g.Elements) == 0 || len(g.Elements) > maxElements {
		return invalid(-1)
	}
	// An evicted id can be reused with the original generation and revisions.
	if g.Version <= evicted {
		return stale
	}
	expected := make(map[string]revs, len(g.Elements))
	for _, e := range g.Elements {
		if !uuidRE.MatchString(e.ID) || e.Gen < 1 || e.GeoRev < 1 || e.TextRev < 1 || e.StyleRev < 1 {
			return invalid(-1)
		}
		if _, ok := expected[e.ID]; ok {
			return invalid(-1)
		}
		expected[e.ID] = e
	}
	matched := 0
	for _, e := range before {
		if want, ok := expected[e.ID]; ok {
			if e.ChangedVersion > g.Version || want != (revs{e.ID, e.GeoRev, e.TextRev, e.StyleRev, e.Gen}) {
				return stale
			}
			matched++
		}
	}
	if matched != len(expected) {
		return stale
	}
	// Regroup only children still ungrouped since the very same deletion.
	for _, group := range g.Regroup {
		section := d.rows[group.SectionID]
		if len(group.IDs) == 0 || section == nil || section.Type != "section" || !section.settled || section.Deleted {
			return invalid(-1)
		}
		if section.ChangedVersion != g.Version || !slices.ContainsFunc(before, func(r row) bool { return r.ID == section.ID && r.Deleted }) {
			return stale
		}
		for _, id := range group.IDs {
			child := d.rows[id]
			if child == nil || child.Deleted || child.ParentID != "" || child.ChangedVersion != g.Version || slices.Contains(d.touched, child) {
				return stale
			}
			if child.Type == "arrow" || child.Type == "section" {
				return invalid(-1)
			}
			child.ParentID = section.ID
			child.GeoRev++
			d.touch(child)
		}
	}
	if len(expected) != len(d.touched) {
		return stale
	}
	for _, e := range d.touched {
		if _, ok := expected[e.ID]; !ok {
			return stale
		}
	}
	return nil
}
