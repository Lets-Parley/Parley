package api

import (
	"errors"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/store"
)

// An org takes at most this many invite enrollments an hour. A 40-person
// kickoff passes; a leaked code cannot fill an org overnight.
const (
	enrollCapLimit  = 100
	enrollCapWindow = time.Hour
)

// handleEnroll lets a space or room invite make a signed-in person a member of
// the space's org, and seats them in the space (#1395).
//
// It sits outside requireOrgMember, because the caller is not a member yet,
// so it never calls orgFrom: the org comes from the same one-query lookup that
// resolves the space, and it is passed explicitly to the audit and the
// security log.
//
// Check order is the disclosure story. The code or handle is verified first,
// on the join door's throttled budget, so a caller without one only ever sees
// the 404 or 403 the anonymous mint door already gives. Only then is the org
// asked whether it enrolls, and a refusal there, a revoked caller and open
// mode all answer the 404 a non-member gets from requireOrgMember.
func (a *app) handleEnroll(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	// gateEmbedded refuses this route already; this is the second lock.
	if p.Embedded || p.IsLinkGuest() {
		http.Error(w, `{"error":"an invite cannot be used from here"}`, http.StatusForbidden)
		return
	}
	var body struct {
		Passcode string `json:"passcode"`
		Handle   string `json:"handle"`
		// Room is set when the invite was a room link. It only shapes the
		// audit detail; the room route decides entry on its own.
		Room bool `json:"room"`
	}
	if err := decodeOptional(w, r, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}

	t, err := a.spaces.EnrollTargetBySlugs(r.Context(), orgSlugFromRoute(r), chi.URLParam(r, "slug"))
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}

	detail := "via space " + t.Space.Slug
	if body.Room {
		detail = "via room"
	}
	in := store.EnrollInput{
		Target:     t,
		UserID:     p.UserID,
		OrgEnrolls: a.authMode == ModeOIDC && (t.SelfService || t.InvitesEnroll),
		Detail:     detail,
		CapLimit:   enrollCapLimit,
		CapWindow:  enrollCapWindow,
	}

	out := store.EnrollBadHandle
	if body.Handle != "" {
		if hash, err := store.HashToken(body.Handle); err == nil {
			in.HandleHash = hash
			if out, err = a.spaces.Enroll(r.Context(), in); err != nil {
				http.Error(w, `{"error":"could not join"}`, http.StatusInternalServerError)
				return
			}
		}
	}
	if out == store.EnrollBadHandle {
		// No usable handle: the passcode decides, on the join door's budget.
		// An open space has none, so nobody proves anything and it never
		// enrolls.
		if t.Space.Passcode != "" && !a.checkSpacePasscode(w, r, t.Space, body.Passcode) {
			return
		}
		in.HandleHash = nil
		in.CodeEnrolls = len(t.Space.Passcode) == passcodeLength
		if out, err = a.spaces.Enroll(r.Context(), in); err != nil {
			http.Error(w, `{"error":"could not join"}`, http.StatusInternalServerError)
			return
		}
	}

	switch out {
	case store.EnrollCapped:
		http.Error(w, `{"error":"too many people joined this org in the last hour — try again later"}`, http.StatusTooManyRequests)
	case store.EnrollJoined:
		logSecEvent(r, secEvent{Event: "org.member.enroll", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		w.WriteHeader(http.StatusNoContent)
	case store.EnrollAlreadyMember:
		logSecEvent(r, secEvent{Event: "space.member.add", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		w.WriteHeader(http.StatusNoContent)
	default:
		logSecEvent(r, secEvent{Event: "org.member.enroll", Outcome: "refused", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		http.Error(w, `{"error":"no such org"}`, http.StatusNotFound)
	}
}
