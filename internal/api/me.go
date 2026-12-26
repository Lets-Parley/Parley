package api

import (
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/store"
)

type meResponse struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// AvatarHue is always the derived integer, never null: clients do
	// arithmetic on it.
	AvatarHue          int    `json:"avatarHue"`
	AvatarIcon         string `json:"avatarIcon"`
	NotificationSounds bool   `json:"notificationSounds"`
	// AnnounceThrows is omitted for a link guest, which has no settings of
	// its own to read back.
	AnnounceThrows *bool `json:"announceThrows,omitempty"`
	// SettingsVersion rises with every settings write, so a client can drop
	// an answer older than one it has already seen. Omitted for a link guest,
	// and by answers that do not read it.
	SettingsVersion *int64 `json:"settingsVersion,omitempty"`
	// LinkSessionID and LinkExpiresAt are set only for a link guest, and name
	// the one room it may take part in and the moment its seat runs out. Both
	// are omitted for an ordinary account, so their presence is what tells a
	// client it is holding a link identity.
	LinkSessionID string `json:"linkSessionId,omitempty"`
	LinkExpiresAt string `json:"linkExpiresAt,omitempty"`
	// JoinCodeLookup says whether POST /api/join-codes/lookup is on, so a
	// client can leave its join-code box out. Set by accountSeesJoinCodeLookup.
	JoinCodeLookup *bool `json:"joinCodeLookup,omitempty"`
}

// avatarID is the only thing the server knows about an icon id. It
// deliberately does not enumerate them, so the picker can grow without a
// server release. The empty string is not an id — it clears the choice.
//
// The retired silhouette ids — parrot, kraken, anchor, lighthouse, wheel,
// gull, buoy, crate, rubber-duck, coffee, terminal, pager — stay valid shapes
// and are simply unknown to every client, which renders initials for them.
// They must never be reused for a portrait.
var avatarID = regexp.MustCompile(`^[a-z0-9-]{1,32}$`)

func avatarHue(userID string) int { return store.AvatarHue(userID) }

func toMeResponse(u store.User) meResponse {
	return meResponse{
		ID: u.ID, Name: u.Name, AvatarHue: avatarHue(u.ID),
		AvatarIcon: u.AvatarIcon, NotificationSounds: u.NotificationSounds,
		AnnounceThrows: &u.AnnounceThrows,
	}
}

// accountSeesJoinCodeLookup adds the lookup switch for a signed-in account. A
// link guest and an embedded session have no join-code box, so they are not
// told, and neither is a caller that had no session.
func (a *app) accountSeesJoinCodeLookup(me *meResponse, p Principal) {
	if p.IsLinkGuest() || p.Embedded {
		return
	}
	on := !a.joinCodeLookupOff
	me.JoinCodeLookup = &on
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		slog.Debug("could not write json response", "error", err)
	}
}

// writeError writes an API error with the JSON media type. Callers that set
// headers such as Retry-After do so before calling it.
func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	writeJSON(w, status, map[string]string{"error": message})
}

// writeErrorJSON writes a lowercase person-facing error through http.Error.
// Use it when the message is not a fixed literal (validation that embeds a
// name or count). Success bodies still go through writeJSON.
func writeErrorJSON(w http.ResponseWriter, status int, msg string) {
	b, err := json.Marshal(map[string]string{"error": msg})
	if err != nil {
		http.Error(w, `{"error":"could not encode error"}`, http.StatusInternalServerError)
		return
	}
	http.Error(w, string(b), status)
}

// handleGetMe answers "who does this cookie say I am". It is the one identity
// route open to a link guest, because it is the only way back from a browser
// that has lost its local storage: the guest still holds a live cookie, but
// without this it resolves as nobody, is dropped into the name gate, and is
// then refused the POST that gate makes — a screen with no way out short of
// re-opening the original link.
//
// Opening the read discloses nothing new. A link guest chose its own display
// name at redemption and already holds the room id it was handed; the reply
// carries that and its own avatar, and never the space, the space slug, another
// member or another session — the same line internal/session.RedactForGuest
// draws around the room envelope.
func (a *app) handleGetMe(w http.ResponseWriter, r *http.Request) {
	p, ok := PrincipalFrom(r.Context())
	if !ok {
		// A cookie that no longer resolves is not a first visit: the client
		// uses this wording to warn that continuing in open mode mints a new
		// anonymous identity rather than restoring the old seat.
		_, cookieErr := r.Cookie(sessionCookie)
		if cookieErr == nil || a.bearerPresented(r) {
			writeError(w, http.StatusUnauthorized, "session ended")
			return
		}
		writeError(w, http.StatusUnauthorized, "not signed in")
		return
	}
	me := toMeResponse(store.User{
		ID: p.UserID, Name: p.Display, AvatarIcon: p.AvatarIcon,
		NotificationSounds: p.NotificationSounds, AnnounceThrows: p.AnnounceThrows,
	})
	if p.IsLinkGuest() {
		me.NotificationSounds = false
		me.AnnounceThrows = nil
		me.LinkSessionID = p.LinkSessionID
		me.LinkExpiresAt = p.TokenExpiresAt.UTC().Format(time.RFC3339)
	} else {
		me.SettingsVersion = &p.SettingsVersion
	}
	a.accountSeesJoinCodeLookup(&me, p)
	writeJSON(w, http.StatusOK, me)
}

// optionalBool reads a field that may be left out (nil) but, when present, must be a boolean.
func optionalBool(raw json.RawMessage) (*bool, bool) {
	if raw == nil {
		return nil, true
	}
	var v bool
	if string(raw) == "null" || json.Unmarshal(raw, &v) != nil {
		return nil, false
	}
	return &v, true
}

func (a *app) handlePatchMeSettings(w http.ResponseWriter, r *http.Request) {
	p, ok := PrincipalFrom(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "not signed in")
		return
	}
	// Raw, so an explicit null is told apart from a field left out.
	var body struct {
		// UserID is the account the client believes it is saving for. When it
		// is sent and names anyone else, the save is refused with 409.
		UserID             string          `json:"userId"`
		NotificationSounds json.RawMessage `json:"notificationSounds"`
		AnnounceThrows     json.RawMessage `json:"announceThrows"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		status, message := httprequest.DecodeError(err)
		writeError(w, status, message)
		return
	}
	if body.UserID != "" && body.UserID != p.UserID {
		writeError(w, http.StatusConflict, "signed in as someone else")
		return
	}
	sounds, okSounds := optionalBool(body.NotificationSounds)
	announce, okAnnounce := optionalBool(body.AnnounceThrows)
	if !okSounds || !okAnnounce || (sounds == nil && announce == nil) {
		writeError(w, http.StatusBadRequest, "notificationSounds or announceThrows must be a boolean")
		return
	}
	u, err := a.users.SetSettings(r.Context(), p.UserID, sounds, announce)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not save settings")
		return
	}
	u.Name, u.AvatarIcon = p.Display, p.AvatarIcon
	me := toMeResponse(u)
	me.SettingsVersion = &u.SettingsVersion
	writeJSON(w, http.StatusOK, me)
}

// handlePatchMeAvatar writes the caller's chosen avatar.
//
// It is its own route rather than a wider POST /api/me because that handler
// mints a new token on every call — an avatar write through it would rotate
// the caller's session cookie and race their other tabs — refuses everything
// with 403 under OIDC before it reads the body, and creates a user when there
// is no principal instead of answering 401.
//
// Link guests reach this handler (see the router). Never decode or write a
// field beyond the avatar icon here: anything more widens what a guest can do.
func (a *app) handlePatchMeAvatar(w http.ResponseWriter, r *http.Request) {
	p, ok := PrincipalFrom(r.Context())
	if !ok {
		writeError(w, http.StatusUnauthorized, "not signed in")
		return
	}

	// accessory is accepted and ignored: the field was removed with the
	// portrait tier, and an older client still sending one should have its
	// icon saved rather than be rejected.
	var body struct {
		Icon string `json:"icon"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		status, message := httprequest.DecodeError(err)
		writeError(w, status, message)
		return
	}
	if body.Icon != "" && !avatarID.MatchString(body.Icon) {
		writeError(w, http.StatusBadRequest, "icon must be lowercase letters, digits or hyphens, 1-32 characters")
		return
	}

	if _, err := a.users.SetAvatar(r.Context(), p.UserID, body.Icon); err != nil {
		writeError(w, http.StatusInternalServerError, "could not save avatar")
		return
	}
	me := toMeResponse(store.User{
		ID: p.UserID, Name: p.Display, AvatarIcon: body.Icon,
		NotificationSounds: p.NotificationSounds, AnnounceThrows: p.AnnounceThrows,
	})
	if !p.IsLinkGuest() {
		// The settings here were read with the principal, so they carry that read's version.
		me.SettingsVersion = &p.SettingsVersion
	}
	a.accountSeesJoinCodeLookup(&me, p)
	writeJSON(w, http.StatusOK, me)
}

// handlePostMe creates an identity, or renames the existing one (rotating its
// token) when the caller already has a valid session cookie.
func (a *app) handlePostMe(w http.ResponseWriter, r *http.Request) {
	// With an identity provider configured this is the whole of the bypass:
	// anyone could otherwise mint themselves an anonymous identity here and
	// never sign in at all. Names come from the provider in that mode, so
	// renaming is refused too rather than being silently overwritten at the
	// next sign-in.
	if a.authMode == ModeOIDC {
		writeError(w, http.StatusForbidden, "this server signs in through its identity provider")
		return
	}

	var body struct {
		Name string `json:"name"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		status, message := httprequest.DecodeError(err)
		writeError(w, status, message)
		return
	}
	name := strings.TrimSpace(body.Name)
	if name == "" || utf8.RuneCountInString(name) > 64 {
		writeError(w, http.StatusBadRequest, "name must be 1-64 characters")
		return
	}

	plain, hash := store.NewToken()

	if p, ok := PrincipalFrom(r.Context()); ok {
		// The token the principal was resolved from, not a cookie read by
		// name: a principal need not have come from a cookie at all.
		u, err := a.users.Rename(r.Context(), p.UserID, name, []byte(p.TokenID), hash)
		if errors.Is(err, store.ErrNoUser) {
			// The token this cookie carries was rotated away — usually by a
			// concurrent rename on another tab. Nothing is broken server-side,
			// so 500 would page a monitor; 401 tells the client the session ended.
			//
			// The cookie is left alone. The rename that won set a fresh one on
			// this same browser, and a clear by name cannot tell the two apart:
			// if this response lands second it wipes the live cookie, the next
			// request finds nobody, and the seat gate mints a new user.
			writeError(w, http.StatusUnauthorized, "session ended")
			return
		}
		if err != nil {
			writeError(w, http.StatusInternalServerError, "could not update name")
			return
		}
		a.setSessionCookie(w, plain)
		me := toMeResponse(u)
		me.SettingsVersion = &u.SettingsVersion
		a.accountSeesJoinCodeLookup(&me, p)
		writeJSON(w, http.StatusOK, me)
		return
	}

	u, err := a.users.CreateOpen(r.Context(), name, hash, throttleKey(r), a.limits.IdentityIPHourly, a.limits.IdentityGlobalHourly)
	var limited *store.IdentityRateLimitError
	if errors.As(err, &limited) {
		a.metrics.incIdentityThrottled()
		w.Header().Set("Retry-After", strconv.Itoa(limited.RetryAfter))
		writeError(w, http.StatusTooManyRequests, "too many identities created — try again after the current hour")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create user")
		return
	}
	// Open mode has a single org and everyone in it. CreateOpen never mints a
	// link-bound row, but the check belongs at the point membership is
	// granted rather than in the reader's head.
	if err := a.grantDefaultOrgMembership(r.Context(), Principal{UserID: u.ID, LinkSessionID: u.LinkSessionID}); err != nil {
		slog.Error("could not map org membership", "user_id", u.ID, "error", err)
	}
	logSecEvent(r, secEvent{
		Event: "auth.signin", ActorUserID: u.ID, ActorSubject: "open", Target: u.ID,
	})
	a.setSessionCookie(w, plain)
	me := toMeResponse(u)
	me.SettingsVersion = &u.SettingsVersion
	writeJSON(w, http.StatusCreated, me)
}

func (a *app) handleDeleteMe(w http.ResponseWriter, r *http.Request) {
	// Sign out spends the credential the principal came from — an embedded
	// session's bearer included — and otherwise whatever cookie was sent. A
	// presented bearer replaces the cookie here exactly as in
	// resolvePrincipal: one that did not resolve signs nobody out, rather
	// than whoever's cookie rode along with it.
	var hash []byte
	if p, ok := PrincipalFrom(r.Context()); ok {
		hash = []byte(p.TokenID)
	} else if c, err := r.Cookie(sessionCookie); err == nil && !a.bearerPresented(r) {
		hash, _ = store.HashToken(c.Value)
	}
	if hash != nil {
		if err := a.users.DeleteToken(r.Context(), hash); err != nil {
			writeError(w, http.StatusInternalServerError, "could not end session")
			return
		}
		// Local first and directly, so revocation on this replica never
		// depends on a database round trip completing.
		a.hub.DisconnectToken(string(hash))
		// Then the other replicas, which hold their own sockets for this
		// token and their own hubs to close them with. Published only after
		// the row is gone: a replica acting on this can then never
		// revalidate the token back into existence. Best-effort — the
		// logout has already succeeded in the database, and revalidate is
		// the backstop if the notification is lost.
		a.notifyRevoke(r.Context(), hash)
		// DELETE /api/me sits outside RequireUser so a guest can spend its
		// cookie. The line is only written when a session_tokens row was
		// actually deleted: no cookie, or one we cannot hash, is silent,
		// otherwise anyone could flood the audit trail with empty actor
		// fields.
		logSecEvent(r, secEvent{Event: "auth.signout"})
	}
	// A presented bearer never owns the browser's first-party cookie — the
	// same rule as above. Clearing it here would expire a parley_session
	// cookie that rode along on the request while its session_tokens row
	// stays valid, silently signing the browser tab out from under it.
	if !a.bearerPresented(r) {
		clearSessionCookie(w, a.secureCookies)
	}
	w.WriteHeader(http.StatusNoContent)
}
