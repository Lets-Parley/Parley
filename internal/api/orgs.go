package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/store"
)

// handleListMyOrgs lists the orgs the caller belongs to. It is what fills the
// org switcher, and what tells a client to show the no-org dead-end instead:
// an empty array is a real answer for a signed-in account whose identity
// provider handed it no claim any org here registered.
//
// Cross-org by definition, so it is one of the two routes that stay outside
// /api/orgs/{org} — asking it to name an org first would be circular.
func (a *app) handleListMyOrgs(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	orgs, err := a.orgs.ForUser(r.Context(), p.UserID)
	if err != nil {
		http.Error(w, `{"error":"could not load your orgs"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, orgs)
}

// refuseOpenMode answers 403 before anything reads the store. Open mode has
// one org and no operator: every identity there is self-minted, so even an
// admin promoted by hand is not trusted to create an org.
func (a *app) refuseOpenMode(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if a.authMode != ModeOIDC {
			http.Error(w, `{"error":"open mode has one org — orgs map to identity-provider groups; creating one needs AUTH_MODE=oidc"}`, http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// DefaultMaxOrgsPerUser is PARLEY_MAX_ORGS_PER_USER when it is unset.
const DefaultMaxOrgsPerUser = 3

var (
	errRevokedCreator   = errors.New("your membership was revoked, so you cannot create an org")
	errClaimNotOperator = errors.New("only an admin of the default org can set a claim value")
)

// handleCreateOrg creates an org, makes the caller its first admin, and
// writes the org.create audit row in the default org's log, all in one
// transaction: an org that cannot be audited is not created.
//
// Any signed-in OIDC user may create one. Only the instance operator may give
// it a claim value, through which everyone else joins at their next sign-in;
// anyone else's org has no claim value, so nobody can capture an existing
// identity-provider group with it, and is capped at maxOrgsPerUser. A person
// whose default-org membership was revoked is refused outright.
func (a *app) handleCreateOrg(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Name       string `json:"name"`
		Slug       string `json:"slug"`
		ClaimValue string `json:"claimValue"`
	}
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&body); err != nil || dec.More() {
		http.Error(w, `{"error":"invalid body"}`, http.StatusBadRequest)
		return
	}
	p, _ := PrincipalFrom(r.Context())
	if p.Embedded {
		http.Error(w, `{"error":"an embedded session cannot create an org"}`, http.StatusForbidden)
		return
	}
	def, err := a.org(r.Context())
	if err != nil {
		http.Error(w, `{"error":"could not load org"}`, http.StatusInternalServerError)
		return
	}
	r = r.WithContext(context.WithValue(r.Context(), orgKey{}, def))
	var org store.Org
	// Read committed, whatever the database default: the creator's standing
	// and their org count are read after the lock on their users row, and
	// must see what committed while this create waited for it.
	err = pgx.BeginTxFunc(r.Context(), a.pool, pgx.TxOptions{IsoLevel: pgx.ReadCommitted}, func(tx pgx.Tx) error {
		operator, revoked, err := a.orgs.CreatorStanding(r.Context(), tx, def.ID, p.UserID)
		if err != nil {
			return err
		}
		n := store.NewOrg{Slug: body.Slug, Name: body.Name, ClaimValue: body.ClaimValue, Admin: p.UserID}
		switch {
		case operator && body.ClaimValue == "":
			return store.ErrBadClaimValue
		case revoked:
			return errRevokedCreator
		case !operator && body.ClaimValue != "":
			return errClaimNotOperator
		case !operator:
			n.Cap = a.maxOrgsPerUser
		}
		org, err = a.orgs.Create(r.Context(), tx, n)
		if err != nil {
			return err
		}
		return a.auditPluginTx(r.Context(), tx, r, "org.create",
			fmt.Sprintf("created org %s (%q) for claim value %q", org.Slug, org.Name, body.ClaimValue))
	})
	switch {
	case errors.Is(err, store.ErrOrgSlugTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error(), "field": "slug"})
	case errors.Is(err, store.ErrClaimValueTaken):
		writeJSON(w, http.StatusConflict, map[string]string{"error": err.Error(), "field": "claimValue"})
	case errors.Is(err, store.ErrBadOrgSlug):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "slug"})
	case errors.Is(err, store.ErrBadOrgName):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "name"})
	case errors.Is(err, errRevokedCreator):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
	case errors.Is(err, errClaimNotOperator):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error(), "field": "claimValue"})
	case errors.Is(err, store.ErrOrgCapReached):
		writeJSON(w, http.StatusForbidden, map[string]string{"error": err.Error()})
	case errors.Is(err, store.ErrBadClaimValue):
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error(), "field": "claimValue"})
	case err != nil:
		slog.Error("creating an org", "error", err)
		http.Error(w, `{"error":"could not create the org"}`, http.StatusInternalServerError)
	default:
		writeJSON(w, http.StatusCreated, map[string]string{
			"slug": org.Slug, "name": org.Name, "claimValue": body.ClaimValue,
		})
	}
}
