package api

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/store"
)

// joinCodeMiss is the one answer every failed lookup gets: an unknown code, a
// removed one, an open space, a malformed body, a 6-character code and the
// lookup being switched off all write these exact bytes, so the endpoint is no
// oracle for whether a code exists.
// lookupGlobalLimit caps lookups, hits and misses, per hour across the whole instance.
// A var only so a test can shrink it.
var lookupGlobalLimit = 1000

// lookupGlobalKey cannot collide with a client key, which always carries an
// address after the "|".
const lookupGlobalKey = "lookup-global"

const joinCodeMiss = `{"error":"no space has that join code"}`

// handleJoinCodeLookup resolves a join code alone to its space, for the
// landing page's "Have a join code?" box, and mints the same short-lived
// invite handle handleMintInviteHandle does. The caller then takes the normal
// org-scoped space entry; nothing about the space beyond its address is
// returned.
//
// The code travels in the body, never the URL, and is never logged. Holding
// it is the capability, exactly as with an invite link, so org tenancy does
// not apply.
//
// One guess here is a guess against every protected space at once, so it only
// resolves 8-character codes and spends from its own budget, 20 per hour per
// client (an IPv6 client is its /64), charged before anything is read and
// refunded on a hit: a 429 says nothing about the code. Every lookup also
// spends from one instance-wide hourly budget, so a botnet stalls at
// lookupGlobalLimit however many addresses it holds. That cap fails closed:
// once it is spent, or cannot be counted, every lookup gets the 429.
func (a *app) handleJoinCodeLookup(w http.ResponseWriter, r *http.Request) {
	if a.joinCodeLookupOff {
		http.Error(w, joinCodeMiss, http.StatusNotFound)
		return
	}
	throttled := func() {
		http.Error(w, `{"error":"too many join code tries — wait an hour, then try again"}`, http.StatusTooManyRequests)
	}
	// One atomic take on the instance-wide budget admits the lookup, hit or
	// miss, before the body is read. It refuses when the cap is spent or the
	// database cannot count it, so the cap fails closed and is never overshot,
	// and a refusal here leaves the client's own budget untouched.
	global := &attemptLimiter{
		pool: a.lookupAttempts.pool, limit: lookupGlobalLimit, window: lookupAttemptWindow,
		onThrottled: a.lookupAttempts.onThrottled,
	}
	if !global.take(r.Context(), lookupGlobalKey) {
		throttled()
		return
	}
	key := "lookup|" + throttleKey(r)
	if !a.lookupAttempts.take(r.Context(), key) {
		throttled()
		return
	}
	miss := func() { http.Error(w, joinCodeMiss, http.StatusNotFound) }

	var body struct {
		Code string `json:"code"`
	}
	if err := httprequest.DecodeJSON(w, r, 4<<10, &body); err != nil {
		miss()
		return
	}
	code := normalizePasscode(body.Code)
	if len(code) != passcodeLength || strings.Trim(code, passcodeAlphabet) != "" {
		miss()
		return
	}
	sp, orgSlug, err := a.spaces.ByPasscode(r.Context(), code)
	if errors.Is(err, store.ErrNoSpace) {
		miss()
		return
	}
	if err != nil {
		http.Error(w, `{"error":"could not look up the join code"}`, http.StatusInternalServerError)
		return
	}

	// A lookup handle never enrolls: the code arrived without its org or
	// space, so it was not handed out as an invite to this one.
	plain, hash := store.NewToken()
	ok, err := a.spaces.CreateInviteHandle(r.Context(), sp.ID, sp.Passcode, hash, time.Now().Add(store.InviteHandleLifetime), false)
	if err != nil {
		http.Error(w, `{"error":"could not prepare the invite"}`, http.StatusInternalServerError)
		return
	}
	if !ok {
		miss()
		return
	}
	a.lookupAttempts.refund(r.Context(), key)
	// path mirrors spacePath in web/src/lib/paths.ts.
	writeJSON(w, http.StatusOK, map[string]any{
		"org": orgSlug, "space": sp.Slug, "path": "/o/" + orgSlug + "/s/" + sp.Slug, "handle": plain,
	})
}
