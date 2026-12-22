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
	p, ok := enrollPrincipal(w, r)
	if !ok {
		return
	}
	var body struct {
		Passcode string `json:"passcode"`
		Handle   string `json:"handle"`
		// Room is set when the invite was a room link. It only shapes the
		// audit detail; the room route decides entry on its own.
		Room bool `json:"room"`
		// Preview checks the invite and answers with the org's name, without
		// joining or spending the handle, so the person can be asked first.
		Preview bool `json:"preview"`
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

	// The credential first: a live handle, else the code on the join door's
	// budget. An open space has no code, so nobody proves anything and it
	// never enrolls.
	var hash []byte
	if body.Handle != "" {
		hash, _ = store.HashToken(body.Handle)
	}
	live, handleEnrolls, revoked, err := a.spaces.InviteCheck(r.Context(), t, p.UserID, hash)
	if err != nil {
		http.Error(w, `{"error":"could not join"}`, http.StatusInternalServerError)
		return
	}
	credentialEnrolls := handleEnrolls
	if live {
		in.HandleHash = hash
	} else {
		if body.Handle != "" && body.Passcode == "" {
			http.Error(w, expiredInvite, http.StatusForbidden)
			return
		}
		if t.Space.Passcode != "" && !a.checkSpacePasscode(w, r, t.Space, body.Passcode) {
			return
		}
		credentialEnrolls = len(t.Space.Passcode) == passcodeLength
		in.CodeEnrolls = credentialEnrolls
	}

	if body.Preview {
		if !credentialEnrolls || !in.OrgEnrolls || revoked {
			http.Error(w, enrollRefused, http.StatusNotFound)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"org": map[string]string{"name": t.Org.Name}})
		return
	}

	out, err := a.spaces.Enroll(r.Context(), in)
	if err != nil {
		http.Error(w, `{"error":"could not join"}`, http.StatusInternalServerError)
		return
	}
	switch out {
	case store.EnrollBadHandle:
		// Spent or expired between the check and the lock.
		http.Error(w, expiredInvite, http.StatusForbidden)
	case store.EnrollCapped:
		http.Error(w, enrollCapped, http.StatusTooManyRequests)
	case store.EnrollJoined:
		logSecEvent(r, secEvent{Event: "org.member.enroll", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		w.WriteHeader(http.StatusNoContent)
	case store.EnrollAlreadyMember:
		logSecEvent(r, secEvent{Event: "space.member.add", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		w.WriteHeader(http.StatusNoContent)
	default:
		logSecEvent(r, secEvent{Event: "org.member.enroll", Outcome: "refused", Target: p.UserID, Org: t.Org.Slug, Space: t.Space.Slug})
		http.Error(w, enrollRefused, http.StatusNotFound)
	}
}

// enrollPrincipal is the caller of an enroll route. The middleware and
// gateEmbedded already refuse a link guest and an embedded session; this is
// the second lock.
func enrollPrincipal(w http.ResponseWriter, r *http.Request) (Principal, bool) {
	p, _ := PrincipalFrom(r.Context())
	if p.Embedded {
		http.Error(w, `{"error":"`+embeddedRefusalMessage+`","code":"embedded"}`, http.StatusForbidden)
		return p, false
	}
	if p.IsLinkGuest() {
		http.Error(w, `{"error":"a guest joining by link cannot do that","code":"link_guest"}`, http.StatusForbidden)
		return p, false
	}
	return p, true
}

// handleRedeemOrgInvite lets an org's own invite link make a signed-in person
// a member of that org (#1397). The token travels in the body and is never
// logged.
//
// Every refusal is the same 404: an unknown, rotated or revoked token, an org
// that does not take invites, open mode, and a revoked caller. Each one also
// keeps the guess it was charged, because a refund only a live token gets
// would tell those cases apart at the ninth try.
func (a *app) handleRedeemOrgInvite(w http.ResponseWriter, r *http.Request) {
	p, ok := enrollPrincipal(w, r)
	if !ok {
		return
	}
	var body struct {
		Token string `json:"token"`
		// Preview answers with the org's name without joining, so the person
		// can be asked first.
		Preview bool `json:"preview"`
	}
	if err := decodeOptional(w, r, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	key := throttleKey(r) + "|org-invite"
	if !a.passcodeAttempts.take(r.Context(), key) {
		http.Error(w, `{"error":"too many tries — wait a minute, then open the invite link again"}`, http.StatusTooManyRequests)
		return
	}
	hash, err := store.HashToken(body.Token)
	if err != nil || a.authMode != ModeOIDC {
		http.Error(w, enrollRefused, http.StatusNotFound)
		return
	}

	if body.Preview {
		inv, err := a.orgs.CheckInvite(r.Context(), hash, p.UserID)
		if err != nil && !errors.Is(err, store.ErrNoInvite) {
			http.Error(w, `{"error":"could not open the invite"}`, http.StatusInternalServerError)
			return
		}
		if err != nil || inv.Revoked || (!inv.Member && !inv.Enrolls) {
			http.Error(w, enrollRefused, http.StatusNotFound)
			return
		}
		a.passcodeAttempts.refund(r.Context(), key)
		writeJSON(w, http.StatusOK, map[string]any{"org": orgRef(inv.Org), "member": inv.Member})
		return
	}

	org, out, err := a.orgs.RedeemInvite(r.Context(), hash, p.UserID, enrollCapLimit, enrollCapWindow)
	if err != nil {
		http.Error(w, `{"error":"could not join"}`, http.StatusInternalServerError)
		return
	}
	switch out {
	case store.EnrollCapped:
		a.passcodeAttempts.refund(r.Context(), key)
		http.Error(w, enrollCapped, http.StatusTooManyRequests)
	case store.EnrollJoined, store.EnrollAlreadyMember:
		a.passcodeAttempts.refund(r.Context(), key)
		if out == store.EnrollJoined {
			logSecEvent(r, secEvent{Event: "org.member.enroll", Target: p.UserID, Org: org.Slug})
		}
		writeJSON(w, http.StatusOK, map[string]any{"org": orgRef(org)})
	default:
		logSecEvent(r, secEvent{Event: "org.member.enroll", Outcome: "refused", Target: p.UserID, Org: org.Slug})
		http.Error(w, enrollRefused, http.StatusNotFound)
	}
}

// orgRef is an org as a holder of its live invite sees it.
func orgRef(o store.Org) map[string]string {
	return map[string]string{"slug": o.Slug, "name": o.Name}
}

const enrollCapped = `{"error":"too many people joined this org in the last hour — try again later","code":"enroll_capped"}`

// enrollRefused is the refusal a non-member gets from requireOrgMember, with
// its own code so the page can tell "this invite cannot add you" apart from
// "you are outside this org".
const enrollRefused = `{"error":"no such org","code":"enroll_refused"}`

// expiredInvite answers a handle that is spent or past its lifetime when no
// code came with it: the link has to be opened again to mint a new one.
const expiredInvite = `{"error":"this invite has expired — open the link again","code":"invite_expired"}`
