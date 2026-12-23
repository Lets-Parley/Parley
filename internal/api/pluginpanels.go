package api

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"os"

	"github.com/lets-parley/parley/internal/plugin"
)

// panel is one installed plugin that ships UI, as the room needs it: what to
// frame, and what it was granted so the bridge knows what to redact against.
type panel struct {
	Bundle  string   `json:"bundle,omitempty"`
	Name    string   `json:"name"`
	Display string   `json:"display,omitempty"`
	Version string   `json:"version"`
	Grants  []string `json:"grants"`
	Slots   []string `json:"slots,omitempty"`
	pinned  bool
}

// handlePluginPanels lists one org's enabled installs that have a UI bundle on
// disk.
//
// It is a read of what is installed, not of what any plugin holds: the grants
// it returns are the same rows the host checks on every call, and they are
// returned so the browser can redact *more*, never so it can decide anything.
// The host re-checks every action regardless of what this said.
//
// The org comes from the room, and the route is mounted under it for exactly
// that reason. A grant being safe to disclose — the host re-checks every one
// at the effect — says nothing about the *enumeration*: which plugins a tenant
// has installed is that tenant's metadata, and this route is reachable by a
// link guest, the least-trusted identity the product mints. Resolving the org
// from the room rather than defaulting it is what stops one link to one
// standup listing every install on the instance.
func (a *app) handlePluginPanels(w http.ResponseWriter, r *http.Request) {
	if a.bundles == nil || a.pool == nil {
		writeJSON(w, http.StatusOK, []panel{})
		return
	}
	org, err := a.orgs.BySpaceID(r.Context(), sessionFrom(r.Context()).SpaceID)
	if err != nil {
		slog.Error("could not resolve the org for a plugin panel list", "error", err)
		http.Error(w, `{"error":"could not list plugins"}`, http.StatusInternalServerError)
		return
	}
	panels, err := a.pluginPanels(r.Context(), org.ID, sessionFrom(r.Context()).ID)
	if err != nil {
		slog.Error("could not list plugin panels", "error", err)
		http.Error(w, `{"error":"could not list plugins"}`, http.StatusInternalServerError)
		return
	}
	p, _ := PrincipalFrom(r.Context())
	exports := a.kindHasExport(sessionFrom(r.Context()).Kind)
	out := make([]panel, 0, len(panels))
	for _, row := range panels {
		row.Slots = filterChromeSlots(row.Slots, p.IsLinkGuest(), exports)
		if len(row.Slots) == 0 {
			continue
		}
		out = append(out, row)
	}
	writeJSON(w, http.StatusOK, out)
}

// handleOrgPluginPanels lists nav chrome for one org. It sits behind
// RequireUser, so a link guest never reaches it: org and space navigation is
// not a bound-room capability.
func (a *app) handleOrgPluginPanels(w http.ResponseWriter, r *http.Request) {
	if a.bundles == nil || a.pool == nil {
		writeJSON(w, http.StatusOK, []panel{})
		return
	}
	org := orgFrom(r.Context())
	// No room here, so only an unscoped session:read is listed: a nav frame
	// is never handed a room to read.
	panels, err := a.pluginPanels(r.Context(), org.ID, "")
	if err != nil {
		slog.Error("could not list plugin panels", "error", err)
		http.Error(w, `{"error":"could not list plugins"}`, http.StatusInternalServerError)
		return
	}
	out := make([]panel, 0, len(panels))
	for _, row := range panels {
		if !containsSlot(row.Slots, "nav") {
			continue
		}
		row.Slots = []string{"nav"}
		out = append(out, row)
	}
	writeJSON(w, http.StatusOK, out)
}

// pluginPanels lists orgID's panels for one room. A session:read grant
// scoped to another session is left off, so the bridge builds that panel no
// view of this room; sessionID "" keeps only an unscoped grant.
func (a *app) pluginPanels(ctx context.Context, orgID, sessionID string) ([]panel, error) {
	rows, err := a.pool.Query(ctx, `
		select i.name, i.version, coalesce(array_agg(g.capability) filter (where g.capability is not null), '{}'),
			exists (select 1 from plugin_installs pin where pin.name = i.name and pin.bundle_digest is not null),
			coalesce(b.digest || '/' || b.key_id, '')
		from plugin_installs i
		left join plugin_bundles b on b.digest = i.bundle_digest and b.key_id = i.bundle_key_id
			and b.version = i.version
		left join plugin_grants g on g.install_id = i.id
			and (g.capability <> 'session:read' or g.scope = '' or g.scope = $2)
		where i.enabled and i.org_id = $1
		group by i.name, i.version, b.digest, b.key_id
		order by i.name`, orgID, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var installed []panel
	for rows.Next() {
		var p panel
		if err := rows.Scan(&p.Name, &p.Version, &p.Grants, &p.pinned, &p.Bundle); err != nil {
			return nil, err
		}
		installed = append(installed, p)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	panels := []panel{}
	for _, p := range installed {
		// An install with no UI bundle is not a panel. Checking the bundle
		// rather than a database column keeps "has UI" a fact about what is
		// deployed, which is the thing the frame route will answer for.
		stored, err := a.bundles.UIBundle(ctx, p.Name, p.Version, p.Bundle)
		if errors.Is(err, plugin.ErrBundleUntrusted) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if stored != nil {
			if stored.UI == nil {
				continue
			}
			p.Slots = declaredSlots(stored.Slots, stored.Slots != nil)
			// A single signed ceremony gives an unambiguous label for the install.
			var pkg pluginPackage
			if stored.KeyID != "" && json.Unmarshal(stored.Manifest, &pkg) == nil && len(pkg.Kinds) == 1 {
				if display := pkg.Kinds[0].Display; len(display) <= 64 {
					p.Display = display
				}
			}
		} else {
			// The public frame has no org, so any pin on this name rules out loose UI.
			if p.pinned || a.bundles.Dir == "" || !plugin.DirBundles(a.bundles.Dir).HasUI(p.Name, p.Version) {
				continue
			}
			a.bundles.WarnLoose(p.Name, p.Version, "ui.js")
			p.Slots = readDeclaredSlots(a.bundles.Dir, p.Name, p.Version)
		}
		if len(p.Slots) == 0 {
			continue
		}
		panels = append(panels, p)
	}
	return panels, nil
}

var allowedUISlots = map[string]bool{
	"panel": true, "room": true, "toolbar": true, "nav": true, "export-menu": true,
}

// readDeclaredSlots is which chrome a deployed UI bundle asked for. A missing
// sidecar is the historical nested panel; an empty list is an explicit nowhere.
func readDeclaredSlots(dir, name, version string) []string {
	body, err := plugin.DirBundles(dir).ReadSlots(name, version)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return declaredSlots(body, err == nil)
}

func declaredSlots(body []byte, present bool) []string {
	if !present {
		return []string{"panel"}
	}
	var raw []any
	if err := json.Unmarshal(body, &raw); err != nil {
		return nil
	}
	slots := make([]string, 0, len(raw))
	for _, v := range raw {
		slot, ok := v.(string)
		if !ok {
			return nil
		}
		slots = append(slots, slot)
	}
	return uniqueAllowedSlots(slots)
}

func uniqueAllowedSlots(slots []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(slots))
	for _, s := range slots {
		if !allowedUISlots[s] || seen[s] {
			continue
		}
		seen[s] = true
		out = append(out, s)
	}
	return out
}

func containsSlot(slots []string, want string) bool {
	for _, s := range slots {
		if s == want {
			return true
		}
	}
	return false
}

// filterChromeSlots is the guest view of declared UI chrome. Nav is org/space
// discovery and is never offered to a link guest. Export-menu is offered to a
// guest only when this room's kind already exports.
func filterChromeSlots(slots []string, guest, exports bool) []string {
	out := make([]string, 0, len(slots))
	for _, s := range slots {
		if guest && s == "nav" {
			continue
		}
		if guest && s == "export-menu" && !exports {
			continue
		}
		out = append(out, s)
	}
	return out
}

func (a *app) kindHasExport(kind string) bool {
	if a.kinds == nil {
		return false
	}
	return a.kinds.HasExport(kind)
}
