package api

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/jackc/pgx/v5"
	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/plugin/bundle"
	"github.com/lets-parley/parley/internal/store"
)

type memberView struct {
	UserID    string `json:"userId"`
	Name      string `json:"name"`
	AvatarHue int    `json:"avatarHue"`
	Spectator bool   `json:"spectator"`
	// Role says who can manage the room. Every member sees it — it is what
	// tells them who to ask.
	Role       string   `json:"role"`
	AvatarIcon string   `json:"avatarIcon"`
	At         *seatRef `json:"at,omitempty"`
}

// seatRef says which live session in this space a member currently has open, so
// the roster can offer "go to where they are". It never names a session outside
// the space, and the roster it rides on is members-only already.
type seatRef struct {
	SessionID string `json:"sessionId"`
	Title     string `json:"title"`
}

// sessionView is store.Session plus the fields the space page derives.
type sessionView struct {
	store.Session
	CanExport bool `json:"canExport"`
	// Here is how many people have a socket open on this session right now.
	// It is deliberately not filtered through the roster: InSessions matches
	// on session_id and seen_at only and never joins members, whereas the
	// seats below are projected through it. So a member removed a moment ago
	// still counts here until their socket closes — immediately on the
	// replica serving the removal, and within ~30s elsewhere via the
	// membership revalidation tick. A headcount that is briefly one too high
	// is a better trade than a second query on every space load.
	Here int `json:"here"`
	// LastActivityAt is store.SessionSummary.LastActivityAt, in UTC — see
	// there for exactly which moments it is the latest of.
	LastActivityAt time.Time `json:"lastActivityAt"`
	// Present names up to presentLimit of the people Here counts, projected
	// through the space roster the caller is already sent: facilitator
	// first, then by name. Someone present who is not a member — a link
	// guest, or a member removed a moment ago whose socket has not closed
	// yet — is counted in Here and never named, because the roster does not
	// name them either. Empty, never null, for an ended or empty room.
	Present []presentPerson `json:"present"`
	// Progress is pokerProgress, standupProgress, or null for a kind that
	// reports none (a plugin kind).
	Progress any `json:"progress"`
	// KindDisplay is the kind's display name, resolved in the space's own
	// org, or the bare id when no row in reach names it. The browser keeps no
	// table of plugin kinds, so this is where a plugin session's name comes
	// from.
	KindDisplay string `json:"kindDisplay"`
}

// presentLimit is how many present people a session row names. The rest are
// in Here.
const presentLimit = 5

// presentPerson is one named person in a live room. A name and nothing else:
// the avatar, role and spectator flag are on the member row with the same id.
type presentPerson struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Facilitator bool   `json:"facilitator"`
}

// pokerProgress counts a poker room's stories and those with a saved estimate.
type pokerProgress struct {
	Kind    string `json:"kind"`
	Settled int    `json:"settled"`
	Total   int    `json:"total"`
}

// standupProgress counts a standup's queue (entries not skipped) and those
// with a non-blank "today" or "blockers" — see store.SessionSummary for why a
// carried-forward "yesterday" does not count. A turn spoken aloud with nothing
// written is not recorded anywhere, so it is not counted either — hence
// "answered", not "spoke".
type standupProgress struct {
	Kind     string `json:"kind"`
	Answered int    `json:"answered"`
	Total    int    `json:"total"`
}

// progressOf is the kind-specific half of a session row. The core kinds
// are named here because the counts come out of their own tables; any other
// kind reports none rather than a zero that would read as "nothing done".
func progressOf(s store.SessionSummary) any {
	switch s.Kind {
	case "core.retro":
		return map[string]any{"kind": s.Kind, "notes": s.RetroNotes, "actions": s.RetroActions}
	case "poker":
		return pokerProgress{Kind: "poker", Settled: s.StoriesEstimated, Total: s.Stories}
	case "standup":
		return standupProgress{Kind: "standup", Answered: s.EntriesAnswered, Total: s.Entries}
	}
	return nil
}

// presentIn names who is in one live room from the ids presence reported,
// keeping only roster members. names is the roster keyed by user id.
func presentIn(sess store.Session, here []string, names map[string]string) []presentPerson {
	out := []presentPerson{}
	for _, uid := range here {
		name, member := names[uid]
		if !member {
			continue
		}
		out = append(out, presentPerson{ID: uid, Name: name, Facilitator: uid == sess.FacilitatorID})
	}
	slices.SortFunc(out, func(a, b presentPerson) int {
		if a.Facilitator != b.Facilitator {
			if a.Facilitator {
				return -1
			}
			return 1
		}
		if c := strings.Compare(a.Name, b.Name); c != 0 {
			return c
		}
		return strings.Compare(a.ID, b.ID)
	})
	if len(out) > presentLimit {
		out = out[:presentLimit]
	}
	return out
}

func (a *app) handleCreateSpace(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())

	var body struct {
		Name string `json:"name"`
		// Open opts out of the passcode; the default is a protected space.
		Open bool `json:"open"`
		// Org names the org by slug; empty means the default org.
		Org string `json:"org"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || utf8.RuneCountInString(name) > 64 {
		http.Error(w, `{"error":"name must be 1-64 characters"}`, http.StatusBadRequest)
		return
	}
	slug := store.Slugify(name)
	if slug == "" {
		http.Error(w, `{"error":"name must contain at least one letter or number"}`, http.StatusBadRequest)
		return
	}

	// Open mode mints anonymous identities, so an org-visible space with no
	// passcode would be a room any visitor could walk into. It gets private
	// spaces; a space is only listed to an org when the org means something.
	visibility := store.VisibilityOrg
	if a.authMode == ModeOpen {
		visibility = store.VisibilityPrivate
	}
	var org store.Org
	if body.Org != "" {
		// One query for existence and membership, so an org the caller is
		// outside and one that does not exist fail after identical work.
		var err error
		org, _, err = a.orgs.MembershipBySlug(r.Context(), body.Org, p.UserID)
		if errors.Is(err, store.ErrNoOrg) || errors.Is(err, store.ErrNotOrgMember) {
			http.Error(w, `{"error":"no such org","code":"not_org_member"}`, http.StatusNotFound)
			return
		}
		if err != nil {
			http.Error(w, `{"error":"could not load org"}`, http.StatusInternalServerError)
			return
		}
	} else {
		var ok bool
		org, ok = a.resolveOrg(w, r)
		if !ok {
			return
		}
		// This route names no org in its path, so requireOrgMember cannot guard
		// it — but the space still lands in one, and every follow-up call against
		// it is org-gated. Creating for an outsider would hand them a space they
		// could not join, open a room in, or set a passcode on. Same 404 as
		// requireOrgMember, and for the same reason: whether an org exists is not
		// disclosed to anyone outside it.
		member, err := a.orgs.IsMember(r.Context(), org.ID, p.UserID)
		if err != nil {
			http.Error(w, `{"error":"could not load org"}`, http.StatusInternalServerError)
			return
		}
		if !member {
			http.Error(w, `{"error":"no such org","code":"not_org_member"}`, http.StatusNotFound)
			return
		}
	}
	var sp store.Space
	create := func(passcode string) (err error) {
		sp, err = a.spaces.Create(r.Context(), org.ID, name, slug, passcode, p.UserID, visibility, a.limits.SpacesPerIdentity)
		return err
	}
	var err error
	if body.Open {
		err = create("")
	} else {
		_, err = freshPasscode(create)
	}
	if errors.Is(err, store.ErrSlugTaken) {
		http.Error(w, `{"error":"that space name is taken — pick another"}`, http.StatusConflict)
		return
	}
	if errors.Is(err, store.ErrQuotaExceeded) {
		http.Error(w, `{"error":"space limit reached for this identity"}`, http.StatusConflict)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not create space"}`, http.StatusInternalServerError)
		return
	}
	// The creator is the one person who has to see the code straight away.
	// orgSlug rides along because a slug alone is no longer an address: the
	// creator is redirected to /o/{org}/s/{slug}, and a client that had to
	// guess the org segment would guess wrong on any instance with two.
	writeJSON(w, http.StatusCreated, map[string]any{
		"id": sp.ID, "slug": sp.Slug, "name": sp.Name, "orgSlug": org.Slug,
		"passcode": sp.Passcode, "protected": sp.Passcode != "",
	})
	logSecEvent(r, secEvent{Event: "space.create", Target: sp.Slug, Org: org.Slug, Space: sp.Slug})
}

// handleListMySpaces lists the spaces the caller belongs to, most recently
// active first, so a signed-in visitor lands on their own tables.
func (a *app) handleListMySpaces(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	spaces, err := a.spaces.ForUser(r.Context(), p.UserID, a.presence.Window)
	if err != nil {
		http.Error(w, `{"error":"could not load your spaces"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, spaces)
}

// handleGetSpace returns name only to non-members; roster requires membership.
// It is the pre-join link-landing route and stays anonymous, so it cannot sit
// behind requireOrgMember, which needs a principal. It resolves its org from
// the URL segment instead, and does so in the same query as the space: a
// nonexistent org, a space in another org, and a slug that exists nowhere all
// have to fail after the same amount of work — see store.Spaces.BySlugInOrg.
func (a *app) handleGetSpace(w http.ResponseWriter, r *http.Request) {
	sp, err := a.spaces.BySlugInOrg(r.Context(), orgSlugFromRoute(r), chi.URLParam(r, "slug"))
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}

	if p, ok := PrincipalFrom(r.Context()); ok {
		if member, err := a.spaces.IsMember(r.Context(), sp.ID, p.UserID); err == nil && member {
			roster, err := a.spaces.Roster(r.Context(), sp.ID)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			sessions, err := a.sessions.SummariesBySpace(r.Context(), sp.ID)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			// A member is "at" a session only while a socket is actually
			// open — on any replica, not just this one.
			open := make([]string, 0, len(sessions))
			for _, sess := range sessions {
				if sess.EndedAt == nil {
					open = append(open, sess.ID)
				}
			}
			// One query for the whole space. Asking per session turned a page
			// load into a round trip per open session.
			here, err := a.presence.InSessions(r.Context(), open)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			seats := map[string]*seatRef{}
			for _, sess := range sessions {
				if sess.EndedAt != nil {
					continue
				}
				for _, uid := range here[sess.ID] {
					if _, taken := seats[uid]; !taken {
						seats[uid] = &seatRef{SessionID: sess.ID, Title: sess.Title}
					}
				}
			}
			// The create dialog offers exactly these: a kind retired in place
			// keeps its row for the sessions that already use it, but must
			// not be offered for a new one.
			// The org comes from the space rather than the context: this
			// route resolves its org from the path slug, so there is no
			// org in the request context to read. Which org is asking
			// matters now that a kind can belong to one.
			org, err := a.orgs.BySpaceID(r.Context(), sp.ID)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			var trusted []string
			if a.bundles != nil {
				for _, key := range a.bundles.Trusted {
					trusted = append(trusted, bundle.KeyID(key))
				}
			}
			kindOpts, err := a.sessions.OfferableKindOptions(r.Context(), org.ID, trusted...)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			// A core kind that is switched off keeps its seeded row.
			kindOpts = slices.DeleteFunc(kindOpts, func(o store.KindOption) bool {
				return !o.Plugin && !a.kinds.KnownInOrg(org.ID, o.Kind)
			})
			kinds := make([]string, len(kindOpts))
			for i, o := range kindOpts {
				kinds[i] = o.Kind
			}
			// The count is the same map the seats came from — InSessions
			// stays exactly one query for the whole page. `here` only ever
			// has entries for open sessions, so an ended one reads 0.
			// Present comes out of the same map and the roster already read,
			// so naming who is in each room costs no query of its own.
			names := make(map[string]string, len(roster))
			for _, m := range roster {
				names[m.UserID] = m.Name
			}
			sessionKinds := make([]string, len(sessions))
			for i, sess := range sessions {
				sessionKinds[i] = sess.Kind
			}
			displays, err := a.sessions.KindDisplays(r.Context(), org.ID, sessionKinds)
			if err != nil {
				http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
				return
			}
			sessionViews := make([]sessionView, len(sessions))
			for i, sess := range sessions {
				display, ok := displays[sess.Kind]
				if !ok {
					display = sess.Kind
				}
				sessionViews[i] = sessionView{
					Session: sess.Session, Here: len(here[sess.ID]),
					LastActivityAt: sess.LastActivityAt.UTC(),
					Present:        presentIn(sess.Session, here[sess.ID], names),
					Progress:       progressOf(sess),
					KindDisplay:    display,
					CanExport:      sess.EndedAt != nil && !p.Embedded && !p.IsLinkGuest() && a.kindHasExport(sess.Kind),
				}
			}
			views := make([]memberView, len(roster))
			for i, m := range roster {
				views[i] = memberView{UserID: m.UserID, Name: m.Name, AvatarHue: avatarHue(m.UserID), Spectator: m.Spectator, Role: m.Role,
					AvatarIcon: m.AvatarIcon, At: seats[m.UserID]}
			}
			// Members can read the passcode any time — passing it on is the
			// whole point of it. Visibility rides alongside it and under the
			// same rule: it is what the settings page shows an owner, and it
			// is deliberately absent from the stranger view below, where
			// "is this room listed to its org" is nobody's business.
			//
			// Except an embedded session: this route is on the embedded
			// allow-list so a meeting frame can show its own room, but a
			// phished 12h embedded bearer must not be able to harvest the
			// passcode of every space its holder belongs to. Everything else
			// in the member view — roster, sessions, kinds, visibility —
			// stays, since none of it is a credential.
			body := map[string]any{
				"slug": sp.Slug, "name": sp.Name, "members": views, "sessions": sessionViews, "kinds": kinds, "kindOptions": kindOpts,
				"protected": sp.Passcode != "", "visibility": sp.Visibility,
			}
			if !p.Embedded {
				body["passcode"] = sp.Passcode
			}
			writeJSON(w, http.StatusOK, body)
			return
		}
	}

	// A stranger learns only the name and whether the door needs a code.
	writeJSON(w, http.StatusOK, map[string]any{
		"slug": sp.Slug, "name": sp.Name, "protected": sp.Passcode != "",
	})
}

// handleMarkSpaceSeen records that a member just opened a space, which is what
// the landing page orders on. Join only ever fires for someone who is not a
// member yet, so without this the list would order by join date.
//
// It is a POST because it writes: rejectCrossSite deliberately waves GETs
// through on the grounds that they change nothing, so the space read must stay
// read-only and the stamp has to arrive on a method the guard actually checks.
// The update matches on the membership row, so it is a silent no-op for anyone
// who is not a member — pinging it can never create or restore a membership.
func (a *app) handleMarkSpaceSeen(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())

	sp, err := a.spaces.BySlug(r.Context(), orgFrom(r.Context()).ID, chi.URLParam(r, "slug"))
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}
	if err := a.spaces.MarkSeen(r.Context(), sp.ID, p.UserID); err != nil {
		slog.Warn("could not stamp space visit", "space", sp.ID, "error", err)
		http.Error(w, `{"error":"could not record the visit"}`, http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *app) handleJoinSpace(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())

	var body struct {
		Passcode string `json:"passcode"`
		// Handle is an invite handle minted by handleMintInviteHandle: what a
		// visitor carries across a provider sign-in instead of the passcode.
		Handle string `json:"handle"`
	}
	// Decode whatever arrives rather than trusting Content-Length: a chunked
	// request declares -1, and skipping the decode would drop a correct
	// passcode and answer 403. An absent body is simply empty.
	if err := decodeOptional(w, r, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}

	sp, err := a.spaces.BySlug(r.Context(), orgFrom(r.Context()).ID, chi.URLParam(r, "slug"))
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}

	// An existing member never re-presents the code — they already live here.
	member, err := a.spaces.IsMember(r.Context(), sp.ID, p.UserID)
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}
	if sp.Passcode != "" && !member {
		// An invite handle stands in for the passcode, and only for the one
		// space it was minted against. Redemption spends it, so a handle that
		// worked a moment ago will not work again; a handle that is wrong,
		// expired, or for another space simply falls through to the passcode
		// check below and is refused there, on the throttled path.
		admitted := false
		if body.Handle != "" {
			hash, err := store.HashToken(body.Handle)
			if err == nil {
				ok, err := a.spaces.RedeemInviteHandle(r.Context(), sp.ID, hash)
				if err != nil {
					http.Error(w, `{"error":"could not join space"}`, http.StatusInternalServerError)
					return
				}
				admitted = ok
			}
		}
		if !admitted && !a.checkSpacePasscode(w, r, sp, body.Passcode) {
			return
		}
	}

	if err := a.spaces.Join(r.Context(), sp.ID, p.UserID); err != nil {
		http.Error(w, `{"error":"could not join space"}`, http.StatusInternalServerError)
		return
	}
	logSecEvent(r, secEvent{Event: "space.member.add", Target: p.UserID, Space: sp.Slug})
	w.WriteHeader(http.StatusNoContent)
}

// handleSetPasscode rotates the passcode, opens the space, or protects an open
// one. It runs behind requireSpaceOwner: members can still read and share the
// code, but only an owner changes who can walk in (#1343). Each change writes
// one org_audit_log row in the same transaction.
func (a *app) handleSetPasscode(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	var body struct {
		Open bool `json:"open"`
	}
	if err := decodeOptional(w, r, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}

	p, _ := PrincipalFrom(r.Context())
	var action string
	set := func(code string) error {
		return a.spaces.SetPasscodeAsOwner(r.Context(), sp.ID, p.UserID, code, func(tx pgx.Tx, wasProtected bool) error {
			switch {
			case code == "":
				action = "space.passcode.remove"
			case wasProtected:
				action = "space.passcode.rotate"
			default:
				action = "space.passcode.protect"
			}
			return a.auditSpaceTx(tx, r, sp, action)
		})
	}
	next, err := "", error(nil)
	if body.Open {
		err = set("")
	} else {
		next, err = freshPasscode(set)
	}
	if errors.Is(err, store.ErrNotOwner) {
		http.Error(w, `{"error":"only a space owner can do that"}`, http.StatusForbidden)
		return
	}
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not update the join code"}`, http.StatusInternalServerError)
		return
	}
	logSecEvent(r, secEvent{Event: action, Target: strings.TrimPrefix(action, "space.passcode."), Space: sp.Slug})
	writeJSON(w, http.StatusOK, map[string]any{"passcode": next, "protected": next != ""})
}

// auditSpaceTx writes one org_audit_log row about a space inside the caller's
// transaction, with the same columns custody writes: the slugs are kept as
// text because both foreign keys are on delete set null.
func (a *app) auditSpaceTx(tx pgx.Tx, r *http.Request, sp store.Space, action string) error {
	org := orgFrom(r.Context())
	p, _ := PrincipalFrom(r.Context())
	_, err := tx.Exec(r.Context(), `
		insert into org_audit_log (org_id, org_slug, space_id, space_slug, actor_id, action, detail)
		values ($1, $2, $3, $4, $5, $6, '')`,
		org.ID, org.Slug, sp.ID, sp.Slug, auditActor(p), action)
	return err
}

// handleSetMemberRole promotes or demotes a member. It runs behind
// requireSpaceOwner, so the caller is already known to own this space.
func (a *app) handleSetMemberRole(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	var body struct {
		Role string `json:"role"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"role is required"}`)
		return
	}

	err := a.spaces.SetRole(r.Context(), sp.ID, chi.URLParam(r, "userId"), body.Role)
	switch {
	case errors.Is(err, store.ErrBadRole):
		http.Error(w, `{"error":"role must be owner or member"}`, http.StatusBadRequest)
	case errors.Is(err, store.ErrNotMember):
		http.Error(w, `{"error":"that person is not a member of this space"}`, http.StatusNotFound)
	case errors.Is(err, store.ErrLastOwner):
		http.Error(w, `{"error":"this space would be left with no owner — promote someone else first, then step down"}`, http.StatusConflict)
	case err != nil:
		http.Error(w, `{"error":"could not change that member's role"}`, http.StatusInternalServerError)
	default:
		logSecEvent(r, secEvent{Event: "space.member.role", Target: chi.URLParam(r, "userId")})
		w.WriteHeader(http.StatusNoContent)
	}
}

// handleRemoveMember revokes membership. Membership is checked against the
// database on every request, so the next thing the removed member does puts
// them back in front of the passcode gate — there is no cache to expire. A
// WebSocket that is already open is not a request, though, so the removal
// also closes their sockets: on this process immediately, on any other one at
// the next revalidation tick.
func (a *app) handleRemoveMember(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	userID := chi.URLParam(r, "userId")
	err := a.spaces.RemoveMember(r.Context(), sp.ID, userID)
	if err == nil {
		a.hub.DisconnectSpaceMember(sp.ID, userID)
	}
	switch {
	case errors.Is(err, store.ErrNotMember):
		http.Error(w, `{"error":"that person is not a member of this space"}`, http.StatusNotFound)
	case errors.Is(err, store.ErrLastOwner):
		http.Error(w, `{"error":"this space would be left with no owner — promote someone else first"}`, http.StatusConflict)
	case err != nil:
		http.Error(w, `{"error":"could not remove that member"}`, http.StatusInternalServerError)
	default:
		logSecEvent(r, secEvent{Event: "space.member.remove", Target: userID})
		w.WriteHeader(http.StatusNoContent)
	}
}

// readName decodes and validates a {"name": …} body against the same 1-64
// character rule space creation uses, so a rename can never produce a name
// that create would have refused.
func readName(w http.ResponseWriter, r *http.Request) (string, bool) {
	var body struct {
		Name string `json:"name"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return "", false
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || utf8.RuneCountInString(name) > 64 {
		http.Error(w, `{"error":"name must be 1-64 characters"}`, http.StatusBadRequest)
		return "", false
	}
	return name, true
}

// handleRenameSpace changes a space's display name. It runs behind
// requireSpaceOwner. The slug does not move with it — see store.Spaces.Rename.
func (a *app) handleRenameSpace(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())
	name, ok := readName(w, r)
	if !ok {
		return
	}
	if err := a.spaces.Rename(r.Context(), sp.ID, name); err != nil {
		http.Error(w, `{"error":"could not rename this space"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"slug": sp.Slug, "name": name})
}

// handleDeleteSpace removes a space and everything in it. Owner-only and
// irreversible.
//
// The rooms are listed before the delete, not after, because afterwards there
// is nothing left to list. Each one is then broadcast: the envelope build
// fails with ErrNoSession on every replica that hears the notification, which
// closes the sockets — see broadcastLocal.
//
// This loop is a latency optimization, not the mechanism. Deleting it does not
// leave anyone stranded: the presence timer reaches the same ErrNoSession
// branch on its next tick, and the membership revalidation tick closes them
// within 30s regardless once the member rows cascade away. It is here so the
// teardown is immediate rather than eventual, which is why removing it does
// not fail TestDeletingClosesTheRoomSockets — that test pins the branch, and
// pinning the loop as well would mean asserting on wall-clock timing.
func (a *app) handleDeleteSpace(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	sessions, err := a.sessions.ListBySpace(r.Context(), sp.ID)
	if err != nil {
		http.Error(w, `{"error":"could not delete this space"}`, http.StatusInternalServerError)
		return
	}
	if err := a.spaces.Delete(r.Context(), sp.ID); errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, `{"error":"could not delete this space"}`, http.StatusInternalServerError)
		return
	}
	for _, sess := range sessions {
		a.broadcastState(r.Context(), sess.ID)
	}
	logSecEvent(r, secEvent{Event: "space.delete", Target: sp.Slug, Space: sp.Slug})
	w.WriteHeader(http.StatusNoContent)
}

// handleRenameRoom retitles a room. Owner-only, like the rest of this group:
// closing a room is the facilitator's call because it is part of running the
// meeting, but renaming and deleting are housekeeping on the space.
func (a *app) handleRenameRoom(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	var body struct {
		Title string `json:"title"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	title := strings.TrimSpace(body.Title)
	if title == "" || utf8.RuneCountInString(title) > 200 {
		http.Error(w, `{"error":"title must be 1-200 characters"}`, http.StatusBadRequest)
		return
	}

	id := chi.URLParam(r, "id")
	if err := a.sessions.Rename(r.Context(), id, sp.ID, title); errors.Is(err, store.ErrNoSession) {
		http.Error(w, `{"error":"no such session"}`, http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, `{"error":"could not rename this room"}`, http.StatusInternalServerError)
		return
	}
	// Everyone already in the room gets the new title without a reload.
	a.broadcastState(r.Context(), id)
	writeJSON(w, http.StatusOK, map[string]any{"id": id, "title": title})
}

// handleDeleteRoom removes a room and its history. Owner-only and
// irreversible — a facilitator who wants the room to stop but the numbers to
// survive closes it instead.
func (a *app) handleDeleteRoom(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	id := chi.URLParam(r, "id")
	next, err := a.sessions.DeleteReturningSuccessor(r.Context(), id, sp.ID)
	if errors.Is(err, store.ErrNoSession) {
		http.Error(w, `{"error":"no such session"}`, http.StatusNotFound)
		return
	} else if err != nil {
		http.Error(w, `{"error":"could not delete this room"}`, http.StatusInternalServerError)
		return
	}
	if next != "" {
		ctx, cancel := context.WithTimeout(a.deliveryCtx, roomDeliveryIOTimeout)
		defer cancel()
		if changed, err := a.sessions.BumpLiveVersion(ctx, next); err != nil {
			slog.Error("refreshing retrospective", "error", err)
		} else if changed {
			a.broadcastState(ctx, next)
		}
	}
	// Closes the sockets on every replica — see handleDeleteSpace.
	a.broadcastState(r.Context(), id)
	w.WriteHeader(http.StatusNoContent)
}

// handleMintInviteHandle trades a space passcode for an opaque, single-use
// handle on that one space.
//
// It exists for the provider sign-in round trip. An invite link carries its
// passcode in the URL fragment so the code never reaches a server log, but a
// fragment does not survive a navigation to the identity provider and back, so
// something has to wait in the browser meanwhile. This is what waits: a
// capability on one space that expires in minutes and dies on first use,
// rather than the passcode itself, which is the door code for everyone.
//
// Anonymous by necessity — the whole point is that the caller has no identity
// yet — and therefore mounted beside handleGetSpace, outside RequireUser and
// requireOrgMember, resolving its org from the URL segment in the same single
// query. It takes that route's 404 posture with it: a bad org, a space in
// another org and a slug that exists nowhere all answer identically, so this
// cannot become a way to enumerate spaces.
//
// It is a passcode attempt, so it spends from the join door's budget under the
// very same key. Anything less would make it an unauthenticated
// passcode-guessing oracle — a worse door than the one it stands beside.
func (a *app) handleMintInviteHandle(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Passcode string `json:"passcode"`
	}
	if err := decodeOptional(w, r, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}

	sp, err := a.spaces.BySlugInOrg(r.Context(), orgSlugFromRoute(r), chi.URLParam(r, "slug"))
	if errors.Is(err, store.ErrNoSpace) {
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not load space"}`, http.StatusInternalServerError)
		return
	}

	if sp.Passcode != "" && !a.checkSpacePasscode(w, r, sp, body.Passcode) {
		return
	}

	// Only an eight-character code mints a handle that may enroll (#1395): a
	// legacy six-character code and an open space still seat existing org
	// members, and never add anyone to the org.
	enrolls := len(sp.Passcode) == passcodeLength
	plain, hash := store.NewToken()
	ok, err := a.spaces.CreateInviteHandle(r.Context(), sp.ID, sp.Passcode, hash, time.Now().Add(store.InviteHandleLifetime), enrolls)
	if err != nil {
		http.Error(w, `{"error":"could not prepare the invite"}`, http.StatusInternalServerError)
		return
	}
	if !ok {
		// The code changed after it was checked: the one presented is stale.
		http.Error(w, passcodeMismatch, http.StatusForbidden)
		return
	}
	// The only time the handle is ever readable: nothing stores it, and no
	// other response carries one.
	writeJSON(w, http.StatusCreated, map[string]any{"handle": plain})
}

// legacySpaceRedirect keeps links minted before space URLs carried an org
// working. It sends /s/{slug} to /o/{org}/s/{slug}, resolving the org
// against the caller's own org memberships and never against a global slug
// lookup, so a space created later in another org cannot change where an
// existing link goes.
//
// 302 rather than the 301 the issue asked for: a membership is revocable, and
// a browser is entitled to cache a 301 forever. A user removed from an org
// would keep being sent into a URL that now answers 404, with nothing the
// server could say to correct it. The redirect is a compatibility shim on a
// legacy path, not a permanent identity for the resource, so the cheaper,
// reversible answer is the honest one.
//
// Anonymous callers, and link guests, fall through to the SPA: with no
// membership to resolve there is no org to name, and the client already knows
// how to put a visitor through sign-in or the name gate. Distinguishing them
// from a signed-in caller with no matching membership matters — the second is
// a genuinely dead link and gets a 404.
//
// The SPA handler is passed in rather than built here so the fallback a
// no-membership caller gets is byte-for-byte the one r.NotFound serves.
func (a *app) legacySpaceRedirect(spa http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		p, ok := PrincipalFrom(r.Context())
		if !ok || p.IsLinkGuest() {
			spa(w, r)
			return
		}
		slug := chi.URLParam(r, "slug")
		orgs, err := a.spaces.OrgSlugsForMemberSpaceSlug(r.Context(), p.UserID, slug)
		if err != nil {
			slog.Error("could not resolve a legacy space link", "error", err)
			http.Error(w, `{"error":"could not resolve that link"}`, http.StatusInternalServerError)
			return
		}
		// Zero and more than one are the same answer on purpose. Zero is a
		// dead link; more than one is only reachable now that slugs repeat
		// across orgs, and guessing between them would drop somebody into
		// another tenant's room. Neither discloses anything: only the
		// caller's own orgs were searched, so a slug held elsewhere is
		// indistinguishable from one that exists nowhere.
		// The miss is the app shell, whose not-found page has a title and a
		// way back, with the 404 kept. It depends only on the request, so it
		// is the same for every slug the caller's orgs do not hold.
		if len(orgs) != 1 {
			spa(&statusWriter{ResponseWriter: w, code: http.StatusNotFound}, r)
			return
		}
		http.Redirect(w, r, "/o/"+url.PathEscape(orgs[0])+"/s/"+url.PathEscape(slug), http.StatusFound)
	}
}

// statusWriter sends code in place of whatever status the wrapped handler
// writes, so the SPA shell can answer a miss as a 404.
type statusWriter struct {
	http.ResponseWriter
	code    int
	written bool
}

func (s *statusWriter) WriteHeader(int) {
	if !s.written {
		s.written = true
		s.ResponseWriter.WriteHeader(s.code)
	}
}

// Unwrap lets http.ResponseController reach the underlying writer.
func (s *statusWriter) Unwrap() http.ResponseWriter { return s.ResponseWriter }

func (s *statusWriter) Write(b []byte) (int, error) {
	s.WriteHeader(0)
	return s.ResponseWriter.Write(b)
}

// handleListOrgSpaces is the org directory: the spaces in this org the caller
// may see, which is every org-visible one plus every one they belong to.
//
// It is mounted inside RequireUser and then requireOrgMember, in that order,
// and the order is the security property rather than a style choice. A link
// guest is a users row in no org and no space, so it must be turned away by
// RequireUser with a 401 before requireOrgMember ever runs — the same answer
// GET /api/spaces gives it, and pinned by TestLinkGuestRouteTable. Reversing
// the two would answer 404 instead, which is a weaker statement, and if the
// directory ever answered at all, one link to one standup would become a
// listing of every org-visible space on the instance.
//
// The org id is read from the request context, never from the URL segment, so
// requireOrgMember stays the single source of truth for which tenant this is.
//
// The answer is one page, never the whole org. An org that has been running
// for a year has more rooms than anybody wants to be sent at once, and this is
// the page a new member is pointed at from the landing page, so it is both the
// first thing they load and the one most likely to be large. `after` is an
// opaque cursor from the previous page's `next`; `limit` is clamped to
// store.DirectoryMaxPageSize rather than refused.
func (a *app) handleListOrgSpaces(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	limit := 0
	if raw := r.URL.Query().Get("limit"); raw != "" {
		n, err := strconv.Atoi(raw)
		if err != nil || n < 1 {
			http.Error(w, `{"error":"limit must be a positive whole number"}`, http.StatusBadRequest)
			return
		}
		limit = n
	}
	page, err := a.spaces.ForOrg(r.Context(), orgFrom(r.Context()).ID, p.UserID,
		r.URL.Query().Get("after"), limit)
	if errors.Is(err, store.ErrBadCursor) {
		// Never a silent restart from the top: a cursor this build did not
		// mint means the caller is asking for a position nobody can name,
		// and answering page one would look like the list had reset.
		http.Error(w, `{"error":"that page cursor is not one we issued"}`, http.StatusBadRequest)
		return
	}
	if err != nil {
		slog.Error("could not list an org's spaces", "error", err)
		http.Error(w, `{"error":"could not load this org's spaces"}`, http.StatusInternalServerError)
		return
	}
	rows, err := a.orgSpaceViews(r, page.Spaces)
	if err != nil {
		slog.Error("could not preview an org's spaces", "error", err)
		http.Error(w, `{"error":"could not load this org's spaces"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Spaces []orgSpaceView `json:"spaces"`
		Next   string         `json:"next,omitempty"`
	}{rows, page.Next})
}

// memberPreviewLimit is how many faces a directory row shows; the rest are in
// memberCount.
const memberPreviewLimit = 5

// orgSpaceView is a directory row. The embedded pointer is nil, and so every
// one of its fields absent, on a row the caller is not a member of: listing
// is not entry, so a listed or passcode space a stranger can see names
// nobody, no room and no title.
type orgSpaceView struct {
	store.OrgSpace
	*SpaceInside
}

// SpaceInside is exported only so encoding/json flattens the embedded pointer.
type SpaceInside struct {
	Role          string                `json:"role"`
	LiveSessions  []liveSession         `json:"liveSessions"`
	MemberCount   int                   `json:"memberCount"`
	MemberPreview []store.MemberPreview `json:"memberPreview"`
	LastSession   *store.EndedSession   `json:"lastSession"`
}

// liveSession is the slice of sessionView a directory row needs, computed
// the same way the space page computes it.
type liveSession struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	KindDisplay string `json:"kindDisplay"`
	Title       string `json:"title"`
	Status      string `json:"status"`
	Here        int    `json:"here"`
	Progress    any    `json:"progress"`
}

// orgSpaceViews fills in the member-only fields for the page's member rows
// with a fixed number of queries, however many spaces the page holds.
func (a *app) orgSpaceViews(r *http.Request, spaces []store.OrgSpace) ([]orgSpaceView, error) {
	ctx := r.Context()
	out := make([]orgSpaceView, len(spaces))
	var ids []string
	for i, sp := range spaces {
		out[i].OrgSpace = sp
		if sp.Member {
			ids = append(ids, sp.ID)
		}
	}
	if len(ids) == 0 {
		return out, nil
	}
	live, err := a.sessions.LiveSummaries(ctx, ids)
	if err != nil {
		return nil, err
	}
	open := make([]string, len(live))
	kinds := make([]string, len(live))
	for i, sess := range live {
		open[i], kinds[i] = sess.ID, sess.Kind
	}
	// InSessions asks nothing for no open rooms; KindDisplays is skipped
	// the same way, so a page with no live room costs three queries.
	here, err := a.presence.InSessions(ctx, open)
	if err != nil {
		return nil, err
	}
	displays := map[string]string{}
	if len(kinds) > 0 {
		if displays, err = a.sessions.KindDisplays(ctx, orgFrom(ctx).ID, kinds); err != nil {
			return nil, err
		}
	}
	members, err := a.spaces.MembersPreview(ctx, ids, memberPreviewLimit)
	if err != nil {
		return nil, err
	}
	last, err := a.sessions.LastEnded(ctx, ids)
	if err != nil {
		return nil, err
	}
	bySpace := map[string][]liveSession{}
	for _, sess := range live {
		display, ok := displays[sess.Kind]
		if !ok {
			display = sess.Kind
		}
		bySpace[sess.SpaceID] = append(bySpace[sess.SpaceID], liveSession{
			ID: sess.ID, Kind: sess.Kind, KindDisplay: display, Title: sess.Title,
			Status: sess.Phase, Here: len(here[sess.ID]), Progress: progressOf(sess),
		})
	}
	for i, sp := range spaces {
		if !sp.Member {
			continue
		}
		m := members[sp.ID]
		in := &SpaceInside{Role: sp.Role, LiveSessions: bySpace[sp.ID], MemberCount: m.Count, MemberPreview: m.Preview}
		if in.LiveSessions == nil {
			in.LiveSessions = []liveSession{}
		}
		if in.MemberPreview == nil {
			in.MemberPreview = []store.MemberPreview{}
		}
		if e, ok := last[sp.ID]; ok {
			in.LastSession = &e
		}
		out[i].SpaceInside = in
	}
	return out, nil
}

// handleSetVisibility lists a space to its org, or takes it back out of the
// directory. Owner-only, like renaming and deleting: it is housekeeping on the
// space rather than something that happens inside one.
//
// The open-mode refusal is checked here, before the store call, and not only
// at creation. Open mode mints anonymous identities on POST /api/me and enrols
// every non-guest in the default org, so an org-visible space there is visible
// to any visitor on the internet — and if it also has no passcode, joinable by
// them. handleCreateSpace already forces private; without this the new route
// would be the way around that guard.
//
// It never touches the passcode. Visibility governs discovery — whether a
// space appears in the directory — and not entry, so a space can be both
// listed and locked, and joining an org-visible space still goes through
// handleJoinSpace's passcode gate exactly as before.
func (a *app) handleSetVisibility(w http.ResponseWriter, r *http.Request) {
	sp := spaceFrom(r.Context())

	var body struct {
		Visibility string `json:"visibility"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"visibility is required"}`)
		return
	}
	if body.Visibility == store.VisibilityOrg && a.authMode == ModeOpen {
		http.Error(w, `{"error":"this instance has no accounts, so every visitor would be in the org — org-visible spaces need sign-in configured"}`, http.StatusForbidden)
		return
	}

	err := a.spaces.SetVisibility(r.Context(), sp.ID, body.Visibility)
	switch {
	case errors.Is(err, store.ErrBadVisibility):
		http.Error(w, `{"error":"visibility must be private or org"}`, http.StatusBadRequest)
	case errors.Is(err, store.ErrNoSpace):
		http.Error(w, `{"error":"no such space"}`, http.StatusNotFound)
	case err != nil:
		http.Error(w, `{"error":"could not change who can see this space"}`, http.StatusInternalServerError)
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
