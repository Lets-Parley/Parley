package api

import (
	"net/http"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"

	"github.com/lets-parley/parley/internal/store"
)

// linkRouteExpectation is what a link guest gets on one route: the status, and
// the body needed to reach the handler at all on the routes it is allowed.
type linkRouteExpectation struct {
	status int
	body   string
}

// linkGuestRouteTable is the whole authorization surface for a link principal,
// route by route, and it is deliberately exhaustive: TestLinkGuestRouteTable
// walks chi's registered routes and fails on any pattern missing from here. A
// new route is therefore not mergeable until somebody has decided what a link
// guest may do with it.
//
// The rule the table encodes: participate actions, reading the bound room, and
// reading its own identity — nothing else. Everything a link guest is refused
// answers 401, 403 or 404 — never 200 with less data, because a partial answer
// is still an answer.
var linkGuestRouteTable = map[string]linkRouteExpectation{
	"GET /api/sessions/{id}/publication/connection":                  {status: http.StatusForbidden},
	"POST /api/sessions/{id}/publication/connection":                 {status: http.StatusForbidden},
	"DELETE /api/sessions/{id}/publication/connection":               {status: http.StatusForbidden},
	"GET /api/sessions/{id}/publication/reviews":                     {status: http.StatusForbidden},
	"POST /api/sessions/{id}/publication/preview":                    {status: http.StatusForbidden},
	"POST /api/sessions/{id}/publication/approve":                    {status: http.StatusForbidden},
	"POST /api/sessions/{id}/jira/search":                            {status: http.StatusForbidden},
	"POST /api/sessions/{id}/jira/import":                            {status: http.StatusForbidden},
	"POST /api/sessions/{id}/jira/write":                             {status: http.StatusForbidden},
	"GET /api/sessions/{id}/publication/reviews/{reviewId}/receipts": {status: http.StatusForbidden},
	"POST /api/sessions/{id}/publication/reviews/{reviewId}/run":     {status: http.StatusForbidden},
	"POST /api/sessions/{id}/publication/reviews/{reviewId}/verify":  {status: http.StatusForbidden},

	// Infrastructure, identical for everyone and carrying nothing about any
	// room. These are the only non-4xx entries outside the bound session.
	// /metrics is unauthenticated when mounted; a link guest sees the same
	// exposition anyone who can reach the process does.
	"GET /healthz":  {status: http.StatusOK},
	"GET /version":  {status: http.StatusOK},
	"GET /readyz":   {status: http.StatusOK},
	"GET /metrics":  {status: http.StatusOK},
	"GET /api/auth": {status: http.StatusOK},
	// The embedded-session handoff, off on this instance, so 404 for everyone.
	// Enabled, both halves still refuse a link guest: the sign-in page binds
	// only for an ordinary account (TestEmbedRefusesLinkGuestBinding).
	"GET /embed/signin":  {status: http.StatusNotFound},
	"POST /embed/signin": {status: http.StatusNotFound},
	"GET /embed/*":       {status: http.StatusNotFound},
	"POST /embed/*":      {status: http.StatusNotFound},
	// The framed add-on documents: the app shell, identical for everyone,
	// and 404 here because embedding is off.
	"GET /embed/meet/sidepanel": {status: http.StatusNotFound},
	"GET /embed/meet/mainstage": {status: http.StatusNotFound},
	"POST /api/embed/handoff":   {status: http.StatusNotFound},
	"POST /api/embed/session":   {status: http.StatusNotFound},
	"GET /api/embed/*":          {status: http.StatusNotFound},
	"POST /api/embed/*":         {status: http.StatusNotFound},
	"GET /auth/login":           {status: http.StatusNotFound},
	"GET /auth/callback":        {status: http.StatusNotFound},
	// The Jira connection, off on this instance. Enabled, the /api routes
	// refuse a link guest 403 and the callback 401 (TestJiraRefusesLinkGuest).
	"GET /auth/jira/callback":                  {status: http.StatusNotFound},
	"POST /api/orgs/{org}/jira/connect":        {status: http.StatusNotFound},
	"GET /api/orgs/{org}/jira/connection":      {status: http.StatusNotFound},
	"DELETE /api/orgs/{org}/jira/connection":   {status: http.StatusNotFound},
	"PUT /api/orgs/{org}/jira/connection/site": {status: http.StatusNotFound},
	// Enabled, 403 (TestJiraEstimateFieldOwnerOnly).
	"GET /api/orgs/{org}/spaces/{slug}/jira-estimate-field/": {status: http.StatusNotFound},
	"PUT /api/orgs/{org}/spaces/{slug}/jira-estimate-field/": {status: http.StatusNotFound},
	// The socket is not an HTTP status, so it is exercised by the WebSocket
	// tests instead: a guest connects to the bound room, and expiry and
	// revocation both sever it.
	"GET /ws": {status: statusExercisedElsewhere},
	// The redemption door itself, which is open to everyone by definition —
	// including someone who already holds a link. A second redemption buys
	// another identity bound to whichever room that token names, never a
	// wider one. With no token in the body it is simply a bad request.
	"POST /api/links/redeem": {status: http.StatusBadRequest},
	// The room's title for whoever holds a live link, open to the same callers
	// as redeeming. It answers for the token in the body, never for the
	// guest's own seat, so an empty body is a link that is not valid.
	"POST /api/links/preview": {status: http.StatusNotFound, body: "{}"},
	// An org invite makes its holder an org member, so a link guest is refused
	// at the door (and again in SQL).
	"POST /api/org-invites/redeem": {status: http.StatusForbidden},
	// The join-code lookup: the code is the capability, as with the invite
	// handle it mints, so a link guest reaches the handler. A miss is 404;
	// TestJoinCodeLookupAllowsALinkGuest covers a hit.
	"POST /api/join-codes/lookup": {status: http.StatusNotFound, body: `{"code":"ZZZZZZZZ"}`},

	// Identity. A link guest may read its own — that is how a browser with no
	// local storage finds its way back into the room — but may not reshape it:
	// renaming itself is the escalation that would let it wear the
	// facilitator's name on the roster. The read carries only the guest's own
	// name, avatar and bound room; TestLinkGuestCanReadOwnIdentity pins the
	// field list so it stays that way.
	// Leaving is the exception to "identity is read-only for a guest": it
	// spends the credential rather than reshaping it, and it is the only way
	// a guest on a borrowed browser can stop the cookie outliving the visit.
	// It deletes the caller's own session_tokens row and nothing else.
	"POST /api/me": {status: http.StatusForbidden},
	"GET /api/me":  {status: http.StatusOK},

	// The frame itself carries no session data at all — it is a static
	// document assembled from what the operator installed. With no PLUGIN_DIR
	// on this instance it is not there to serve.
	"GET /plugin-ui/{name}/{version}": {status: http.StatusNotFound},
	"DELETE /api/me":                  {status: http.StatusNoContent},
	// A guest picks its own avatar: the write touches only the caller's own
	// users row and never the name. TestLinkGuestCanSetOwnAvatar pins that.
	"PATCH /api/me/avatar":   {status: http.StatusOK, body: `{"icon":"fox"}`},
	"PATCH /api/me/settings": {status: http.StatusForbidden},
	// The calendar feed is an account credential. A link guest has no account,
	// so minting, reading and revoking one are refused before any token is
	// written. The feed itself is not a cookie route: a bad token is 404,
	// whether or not the caller also holds a link.
	"GET /api/me/ics":    {status: http.StatusForbidden},
	"POST /api/me/ics":   {status: http.StatusForbidden},
	"DELETE /api/me/ics": {status: http.StatusForbidden},
	"GET /ics/{token}":   {status: http.StatusNotFound},
	// Away days are an account's own. A link guest has no account and is in
	// no space's eligible count, so it may not set, read or clear any.
	"GET /api/me/away":         {status: http.StatusForbidden},
	"POST /api/me/away":        {status: http.StatusForbidden},
	"DELETE /api/me/away/{id}": {status: http.StatusForbidden},

	// The legacy space-link shim. A link guest belongs to no org, so there is
	// nothing for it to resolve against — and resolving it against somebody
	// else's memberships is exactly the escalation the whole table exists to
	// prevent. It gets the app shell, the same 200 an anonymous visitor gets,
	// and the client sends it wherever its own bound room is.
	"GET /s/{slug}": {status: http.StatusOK},

	// Orgs and spaces. A link is bound to one room, never a space, and never
	// the org around it, so none of this is visible.
	//
	// Every entry below kept the status its un-prefixed predecessor answered,
	// and the two mechanisms behind those statuses are not interchangeable.
	// The public space view answers 403 through rejectLinkPrincipal, which is
	// why it stays mounted with that middleware and outside RequireUser. The
	// list and the write routes answer 401 through RequireUser, which is why
	// RequireUser stays ahead of requireOrgMember on them — reversing the two
	// would turn those 401s into 404s. The owner routes answer 404, formerly
	// from requireSpaceOwner's slug lookup and now from requireOrgMember one
	// step earlier: a link guest belongs to no org.
	"GET /api/orgs": {status: http.StatusUnauthorized},
	// Creating an org is the instance operator's; RequireUser turns a link
	// guest away first, and requireInstanceOperator refuses one again.
	"POST /api/orgs":   {status: http.StatusUnauthorized},
	"GET /api/spaces":  {status: http.StatusUnauthorized},
	"POST /api/spaces": {status: http.StatusUnauthorized},
	// The catalog is for accounts in an org; a link guest belongs to none.
	"GET /api/catalog":            {status: http.StatusUnauthorized},
	"DELETE /api/catalog/bundles": {status: http.StatusUnauthorized},
	"POST /api/catalog/bundles":   {status: http.StatusUnauthorized},
	"GET /api/catalog/loaded":     {status: http.StatusUnauthorized},
	// The org directory. A link guest belongs to no org, so it gets nothing
	// here — and specifically 401 from RequireUser rather than 404 from
	// requireOrgMember, because RequireUser is mounted first. That ordering is
	// the whole guarantee: this route lists every org-visible space in the
	// org, so a link handed to a stranger must never reach it.
	"GET /api/orgs/{org}/spaces":         {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/plugins/panels": {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/spaces/{slug}":  {status: http.StatusForbidden},
	// Minting an invite handle is anonymous by design, so a link guest reaches
	// it with a principal in hand — and gets nothing. A link is a capability
	// on one room; a handle is a capability on the space around it, which is
	// wider than the grant. rejectLinkPrincipal refuses it at the door, the
	// same 403 the public space read answers, before any passcode is compared.
	"POST /api/orgs/{org}/spaces/{slug}/invite": {status: http.StatusForbidden},
	// Enrolling is the invite's widest grant, so a link guest is refused at
	// the door (and again in SQL).
	"POST /api/orgs/{org}/spaces/{slug}/enroll": {status: http.StatusForbidden},
	"PATCH /api/orgs/{org}/spaces/{slug}":       {status: http.StatusNotFound},
	// Owner-only, and behind requireOrgMember, which a link guest fails first:
	// 404, the same answer the other owner routes give it.
	"PATCH /api/orgs/{org}/spaces/{slug}/visibility": {status: http.StatusNotFound},
	"DELETE /api/orgs/{org}/spaces/{slug}":           {status: http.StatusNotFound},
	"POST /api/orgs/{org}/spaces/{slug}/join":        {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/seen":        {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/passcode":    {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/sessions":    {status: http.StatusUnauthorized},
	// A space's decks, read and write alike: RequireUser is the first
	// middleware on the tree, so a link guest is turned away at the door with
	// 401. Its capability is one room, and the deck templates of the space
	// around that room are not part of it.
	// The standup schedule: rejectLinkPrincipal comes first, so a guest is
	// told plainly it cannot, before any space lookup runs.
	"GET /api/orgs/{org}/spaces/{slug}/standup-schedule/": {status: http.StatusForbidden},
	"PUT /api/orgs/{org}/spaces/{slug}/standup-schedule/": {status: http.StatusForbidden},
	// The team participation trend is the space's, for its members: a link
	// to one room is refused at the door before any space lookup runs.
	"GET /api/orgs/{org}/spaces/{slug}/standup-trend": {status: http.StatusForbidden},
	// The standup webhook, owner-only on every verb, and refused the same way.
	"GET /api/orgs/{org}/spaces/{slug}/standup-webhook/":    {status: http.StatusForbidden},
	"PUT /api/orgs/{org}/spaces/{slug}/standup-webhook/":    {status: http.StatusForbidden},
	"DELETE /api/orgs/{org}/spaces/{slug}/standup-webhook/": {status: http.StatusForbidden},
	"GET /api/orgs/{org}/spaces/{slug}/decks/":              {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/decks/":             {status: http.StatusUnauthorized},
	"PATCH /api/orgs/{org}/spaces/{slug}/decks/{deckId}":    {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/spaces/{slug}/decks/{deckId}":   {status: http.StatusUnauthorized},
	// A space's kudos, on every verb. Guests neither send nor receive, and
	// RequireUser turns one away before any space middleware could 404 it.
	"GET /api/orgs/{org}/spaces/{slug}/kudos/":                 {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/kudos/":                {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/spaces/{slug}/kudos/{id}":          {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/kudos/{id}/seen":       {status: http.StatusUnauthorized},
	"PUT /api/orgs/{org}/spaces/{slug}/kudos/{id}/answer":      {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/spaces/{slug}/kudos/{id}/answer":   {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/spaces/{slug}/members/{userId}/role": {status: http.StatusNotFound},
	"DELETE /api/orgs/{org}/spaces/{slug}/members/{userId}/":   {status: http.StatusNotFound},
	"PATCH /api/orgs/{org}/spaces/{slug}/sessions/{id}/":       {status: http.StatusNotFound},
	"DELETE /api/orgs/{org}/spaces/{slug}/sessions/{id}/":      {status: http.StatusNotFound},

	// Org custody, all of it 401 and all of it for the same reason:
	// RequireUser is the first middleware on the tree, ahead of
	// requireOrgMember and requireOrgAdmin. A link guest belongs to no org and
	// can never be an admin of one, so it is turned away before anything here
	// resolves a slug — and specifically with 401 rather than 404, so the
	// ordering that produces it is pinned. This is the widest surface in the
	// product: it lists every space in an org, private ones included, and
	// purges the org. A link handed to a stranger must not reach a byte of it.
	"DELETE /api/orgs/{org}/":                         {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/spaces":                {status: http.StatusUnauthorized},
	"PATCH /api/orgs/{org}/admin/spaces/{slug}":       {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/admin/spaces/{slug}":      {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/spaces/{slug}/owners": {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/spaces/{slug}/claim":  {status: http.StatusUnauthorized},
	// Plugin administration, behind the same RequireUser gate: a link guest is
	// not a user, so it never reaches the org-membership check behind it.
	"GET /api/orgs/{org}/admin/plugins/":                  {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/":                 {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/preview":          {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/{id}/upgrade":     {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/{id}/rollback":    {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/plugins/{id}/settings":     {status: http.StatusUnauthorized},
	"PUT /api/orgs/{org}/admin/plugins/{id}/settings":     {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/{id}/enabled":     {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/admin/plugins/{id}":           {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/plugins/themes":           {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/admin/plugins/themes":         {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/members":                   {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/members/{userId}/role":    {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/admin/members/{userId}":       {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/members/{userId}/restore": {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/audit":                     {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/audit/settings":            {status: http.StatusUnauthorized},
	"PATCH /api/orgs/{org}/admin/audit/settings":          {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/invites/settings":          {status: http.StatusUnauthorized},
	"PATCH /api/orgs/{org}/admin/invites/settings":        {status: http.StatusUnauthorized},
	"GET /api/orgs/{org}/admin/invites/link":              {status: http.StatusUnauthorized},
	"POST /api/orgs/{org}/admin/invites/link":             {status: http.StatusUnauthorized},
	"DELETE /api/orgs/{org}/admin/invites/link":           {status: http.StatusUnauthorized},

	// The bound room. Reading it and taking part in it is the whole grant.
	"GET /api/sessions/{id}/": {status: http.StatusOK},
	// A link guest sees the same plugin panels its own room does: the list
	// names installs and grants, and a grant is not a secret. It is scoped to
	// the room's org, which is the only org a guest has any relationship to.
	"GET /api/sessions/{id}/plugins/panels": {status: http.StatusOK},
	// The dispatcher is mounted for every method so that it, not chi, decides
	// 404-vs-405. This table classifies route *patterns*, so {action} here is
	// one representative name — voting, the participate capability — and every
	// other verb on the same action is simply the wrong verb. The action names
	// behind the pattern are enumerated per kind by TestLinkGuestActionVerbs;
	// this entry deliberately does not stand in for them.
	"POST /api/sessions/{id}/actions/{action}":    {status: http.StatusNoContent, body: `{"storyId":"{storyId}","value":"5"}`},
	"GET /api/sessions/{id}/actions/{action}":     {status: http.StatusMethodNotAllowed},
	"HEAD /api/sessions/{id}/actions/{action}":    {status: http.StatusMethodNotAllowed},
	"PUT /api/sessions/{id}/actions/{action}":     {status: http.StatusMethodNotAllowed},
	"PATCH /api/sessions/{id}/actions/{action}":   {status: http.StatusMethodNotAllowed},
	"DELETE /api/sessions/{id}/actions/{action}":  {status: http.StatusMethodNotAllowed},
	"QUERY /api/sessions/{id}/actions/{action}":   {status: http.StatusMethodNotAllowed},
	"CONNECT /api/sessions/{id}/actions/{action}": {status: http.StatusMethodNotAllowed},
	"OPTIONS /api/sessions/{id}/actions/{action}": {status: http.StatusMethodNotAllowed},
	"TRACE /api/sessions/{id}/actions/{action}":   {status: http.StatusMethodNotAllowed},
	// A seat emote is participation: shown, never stored.
	"POST /api/sessions/{id}/emote": {status: http.StatusNoContent, body: `{"emote":"party"}`},
	// Opting out of throws writes only the guest's own participant row. This
	// guest has no socket yet, so it has no row: the handler's 409, past every
	// link gate, is the allowed answer here.
	"PUT /api/sessions/{id}/throw-pref": {status: http.StatusConflict, body: `{"acceptsThrows":false}`},

	// …and everything else inside it, each shut explicitly. Spectating is a
	// member flag with no row for a guest to write, so it is refused rather
	// than accepted as a lie.
	"POST /api/sessions/{id}/spectator": {status: http.StatusForbidden},
	"GET /api/sessions/{id}/export.csv": {status: http.StatusForbidden},
	// "Needs you" is who asked a member for help. A guest is never asked and
	// never asks, so it has nothing here to read.
	"GET /api/sessions/{id}/mentions":           {status: http.StatusForbidden},
	"GET /api/sessions/{id}/standup-suggestion": {status: http.StatusForbidden},
	"POST /api/sessions/{id}/facilitator/claim": {status: http.StatusForbidden},
	"POST /api/sessions/{id}/facilitator":       {status: http.StatusForbidden},
	"PUT /api/sessions/{id}/throws":             {status: http.StatusForbidden},
	// Removing someone from the room is the facilitator's, and a link guest
	// can never hold that role — the claim route above refuses it too.
	"POST /api/sessions/{id}/participants/{userId}/remove": {status: http.StatusForbidden},
	"DELETE /api/sessions/{id}/":                           {status: http.StatusForbidden},
	"POST /api/sessions/{id}/reopen":                       {status: http.StatusForbidden},
	"GET /api/sessions/{id}/links":                         {status: http.StatusForbidden},
	"POST /api/sessions/{id}/links":                        {status: http.StatusForbidden},
	"DELETE /api/sessions/{id}/links/{linkId}":             {status: http.StatusForbidden},
}

// statusExercisedElsewhere marks a route whose answer is not an HTTP status.
const statusExercisedElsewhere = -1

func TestLinkGuestRouteTable(t *testing.T) {
	srv := testServerWith(t, testPool(t), Options{AllowedOrigin: testOrigin, MetricsEnabled: true})
	fac, id, guest := mintAndRedeem(t, srv, "Route Table Space")

	// A story, selected, so the participate action the table exercises is a
	// real 204 rather than a 409 about there being nothing to vote on.
	story := addStory(t, srv, id, "Story", fac)
	selectStory(t, srv, id, story, fac)
	_, sess := doJSON(t, srv, "GET", "/api/sessions/"+id, "", fac)
	slug, _ := sess["spaceSlug"].(string)
	_, list := doJSON(t, srv, "GET", "/api/sessions/"+id+"/links", "", fac)
	linkID := list["links"].([]any)[0].(map[string]any)["id"].(string)
	_, me := doJSON(t, srv, "GET", "/api/me", "", fac)
	userID, _ := me["id"].(string)

	// DELETE /api/me spends the credential it is called with, so exercising
	// it with `guest` would make every route the walk reaches afterwards
	// answer for a signed-out caller instead of a link guest. It gets a second
	// guest of its own, and the walk's order stops mattering.
	_, minted := mintLink(t, srv, id, fac)
	r, body, leaver := redeem(t, srv, minted["token"].(string), "Lee")
	if r.StatusCode != http.StatusCreated || leaver == nil {
		t.Fatalf("redeem the second guest: got %d (%v)", r.StatusCode, body)
	}

	replace := strings.NewReplacer(
		"{id}", id,
		"{org}", store.DefaultOrgSlug,
		"{slug}", slug,
		"{action}", "vote",
		"{linkId}", linkID,
		"{userId}", userID,
		"{storyId}", story,
	)

	routes, ok := srv.Config.Handler.(*Handler).Handler.(chi.Routes)
	if !ok {
		t.Fatal("router is not walkable")
	}
	seen := map[string]bool{}
	err := chi.Walk(routes, func(method, route string, _ http.Handler, _ ...func(http.Handler) http.Handler) error {
		key := method + " " + route
		if route == "/*" {
			return nil // the SPA fallback, which serves the frontend to anyone.
		}
		seen[key] = true
		want, classified := linkGuestRouteTable[key]
		if !classified {
			t.Errorf("route %q is not classified in linkGuestRouteTable — decide what a link guest may do with it", key)
			return nil
		}
		if want.status == statusExercisedElsewhere {
			return nil
		}
		verb := method
		if verb == "*" {
			verb = http.MethodPost
		}
		path := replace.Replace(strings.TrimSuffix(route, "/"))
		if path == "" {
			path = "/"
		}
		cookie := guest
		if key == "DELETE /api/me" {
			cookie = leaver
		}
		got, err := requestStatus(srv, verb, path, replace.Replace(want.body), cookie)
		if err != nil {
			t.Errorf("%s: %v", key, err)
			return nil
		}
		if got != want.status {
			t.Errorf("%s as a link guest: got %d, want %d", key, got, want.status)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for key := range linkGuestRouteTable {
		if !seen[key] {
			t.Errorf("linkGuestRouteTable classifies %q, which is no longer a route", key)
		}
	}
}
