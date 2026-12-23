package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"sort"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/lets-parley/parley/internal/api/custody"
	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/plugin/bundle"
	"github.com/lets-parley/parley/internal/store"
)

// The instance plugin catalog: signed bundles stored once for every org.
//
// Uploading is an instance-wide act, so it belongs to the default org's
// admins — the curators — and to nobody else, whatever they administer.
// Browsing is open to anyone who belongs to at least one org, because every
// org admin chooses from it; the projection they read names no uploader, no
// org and no install count.

const (
	bundleContentType = "application/vnd.parley.bundle"
	bundleUploadPath  = "/api/catalog/bundles"
)

// isBundleUpload is the one request requireJSONBody lets through without a
// JSON body, and limitAPIRequestBody lets past its JSON cap. It is an exact
// method, path and type match, never a prefix: a matching rule that grew a
// wildcard would exempt routes nobody meant to. The type is not a
// CORS-safelisted one, so a cross-site page cannot send it without a
// preflight, and rejectCrossSite still runs ahead of the exemption.
func isBundleUpload(r *http.Request) bool {
	return r.Method == http.MethodPost && r.URL.Path == bundleUploadPath &&
		r.Header.Get("Content-Type") == bundleContentType
}

// requireInstanceOperator admits the instance operator: a non-revoked admin
// of the default org, and nobody else. It gates the instance-wide acts — the
// plugin catalog and creating an org. It runs behind RequireUser and reads no
// URL parameter: the org is always the default one, so an admin of any other
// org is refused 403 here. An embedded session or a link guest is never an
// operator, whoever holds it. The membership is re-read on every request, so a
// revocation takes effect at once. It puts the default org in the context, so
// the audit row names it.
func (a *app) requireInstanceOperator(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p, ok := PrincipalFrom(r.Context())
		if !ok {
			http.Error(w, `{"error":"not signed in"}`, http.StatusUnauthorized)
			return
		}
		org, operator, err := a.instanceOperator(r.Context(), p)
		if err != nil {
			http.Error(w, `{"error":"could not load org"}`, http.StatusInternalServerError)
			return
		}
		if !operator {
			refuseOperator(w)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), orgKey{}, org)))
	})
}

func refuseOperator(w http.ResponseWriter) {
	http.Error(w, `{"error":"only an admin of the default org can do that"}`, http.StatusForbidden)
}

// operatorRefused answers a write whose actor check failed the way
// requireInstanceOperator does, which is the same for everybody it refuses,
// and reports whether err was one.
func operatorRefused(w http.ResponseWriter, err error) bool {
	if errors.Is(err, custody.ErrNotInOrg) || errors.Is(err, custody.ErrNotAdmin) {
		refuseOperator(w)
		return true
	}
	return false
}

// instanceOperator reports whether p is a non-revoked admin of the default
// org. An embedded session or a link guest is never one, whoever holds it.
func (a *app) instanceOperator(ctx context.Context, p Principal) (store.Org, bool, error) {
	if p.Embedded || p.IsLinkGuest() || p.UserID == "" {
		return store.Org{}, false, nil
	}
	org, err := a.org(ctx)
	if err != nil {
		return store.Org{}, false, err
	}
	role, err := a.orgs.RoleOf(ctx, org.ID, p.UserID)
	if errors.Is(err, store.ErrNotOrgMember) {
		return org, false, nil
	}
	if err != nil {
		return org, false, err
	}
	return org, role == store.OrgRoleAdmin, nil
}

// catalogVersion is one stored bundle as the catalog shows it. Its digest
// and key id together name exactly one row, and are what an install names.
type catalogVersion struct {
	Version  string                  `json:"version"`
	Digest   string                  `json:"digest"`
	KeyID    string                  `json:"key_id"`
	Grants   []plugin.DescribedGrant `json:"grants"`
	Settings json.RawMessage         `json:"settings,omitempty"`
	// Provides is the display names of the session kinds it declares.
	Provides    []string  `json:"provides"`
	PublishedAt time.Time `json:"published_at"`
}

type catalogPlugin struct {
	Name     string           `json:"name"`
	Versions []catalogVersion `json:"versions"`
}

type catalogView struct {
	CanUpload bool            `json:"can_upload"`
	Plugins   []catalogPlugin `json:"plugins"`
}

// project builds a version's view from its manifest alone. The capability
// copy comes from describe.go, never from anything the bundle wrote.
func project(version, digest, keyID string, manifest []byte, published time.Time) catalogVersion {
	var m pluginPackage
	_ = json.Unmarshal(manifest, &m)
	provides := []string{}
	for _, k := range m.Kinds {
		provides = append(provides, k.Display)
	}
	return catalogVersion{
		Version: version, Digest: digest, KeyID: keyID,
		Grants: plugin.DescribeAll(m.grants()), Settings: m.Settings,
		Provides: provides, PublishedAt: published,
	}
}

func (a *app) handleCatalog(w http.ResponseWriter, r *http.Request) {
	p, _ := PrincipalFrom(r.Context())
	orgs, err := a.orgs.ForUser(r.Context(), p.UserID)
	if err != nil {
		http.Error(w, `{"error":"could not load the catalog"}`, http.StatusInternalServerError)
		return
	}
	if len(orgs) == 0 {
		http.Error(w, `{"error":"the catalog is open to members of an org"}`, http.StatusForbidden)
		return
	}
	_, curator, err := a.instanceOperator(r.Context(), p)
	if err != nil {
		http.Error(w, `{"error":"could not load the catalog"}`, http.StatusInternalServerError)
		return
	}
	view := catalogView{CanUpload: curator, Plugins: []catalogPlugin{}}
	rows, err := a.pool.Query(r.Context(), `
		select name, version, digest, key_id, manifest, uploaded_at from plugin_bundles
        where removed_at is null
		order by name, uploaded_at desc, key_id desc`)
	if err != nil {
		http.Error(w, `{"error":"could not load the catalog"}`, http.StatusInternalServerError)
		return
	}
	defer rows.Close()
	for rows.Next() {
		var name, version, digest, keyID string
		var manifest []byte
		var published time.Time
		if err := rows.Scan(&name, &version, &digest, &keyID, &manifest, &published); err != nil {
			http.Error(w, `{"error":"could not load the catalog"}`, http.StatusInternalServerError)
			return
		}
		if n := len(view.Plugins); n == 0 || view.Plugins[n-1].Name != name {
			view.Plugins = append(view.Plugins, catalogPlugin{Name: name})
		}
		last := &view.Plugins[len(view.Plugins)-1]
		last.Versions = append(last.Versions, project(version, digest, keyID, manifest, published))
	}
	if rows.Err() != nil {
		http.Error(w, `{"error":"could not load the catalog"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, view)
}

// signatureRefusals are the verification failures about who signed a bundle,
// as opposed to how it was packed. They are security events.
var signatureRefusals = []error{bundle.ErrBadSignature, bundle.ErrUntrustedKey, bundle.ErrUnsigned}

var packingRefusals = []error{
	bundle.ErrUnlisted, bundle.ErrMissing, bundle.ErrDigestMismatch, bundle.ErrPath,
	bundle.ErrNotRegular, bundle.ErrDuplicate, bundle.ErrUnknownFile, bundle.ErrWasmTooLarge,
	bundle.ErrTooLarge, bundle.ErrMalformed,
}

func isAny(err error, targets []error) bool {
	for _, t := range targets {
		if errors.Is(err, t) {
			return true
		}
	}
	return false
}

func (a *app) handleUploadBundle(w http.ResponseWriter, r *http.Request) {
	if !isBundleUpload(r) {
		http.Error(w, `{"error":"content-type must be `+bundleContentType+`"}`, http.StatusUnsupportedMediaType)
		return
	}
	if a.bundles == nil || a.bundles.Pool == nil {
		http.Error(w, `{"error":"the plugin catalog is not available on this instance"}`, http.StatusServiceUnavailable)
		return
	}
	// limitAPIRequestBody passes this body through unread, so this is its
	// only cap, and it runs only behind requireInstanceOperator.
	archive, err := io.ReadAll(http.MaxBytesReader(w, r.Body, bundle.MaxUpload))
	if err != nil {
		http.Error(w, `{"error":"the bundle is too large"}`, http.StatusRequestEntityTooLarge)
		return
	}
	p, _ := PrincipalFrom(r.Context())
	b, added, err := a.bundles.Add(r.Context(), actorCheck(r), archive, auditActor(p))
	switch {
	case err == nil:
	case operatorRefused(w, err):
		return
	case errors.Is(err, plugin.ErrBundleConflict):
		http.Error(w, `{"error":"another bundle already holds this plugin name and version"}`, http.StatusConflict)
		return
	case isAny(err, signatureRefusals):
		// Audited: a refused signature is somebody trying to put code on
		// every org's shelf that this instance does not trust. No bytes and
		// no error text from the bundle are recorded.
		if err := a.auditAsAdmin(r, "plugin.catalog.refused", "a bundle's signature did not verify against a trusted key"); operatorRefused(w, err) {
			return
		}
		http.Error(w, `{"error":"the bundle is not signed by a key this instance trusts"}`, http.StatusUnprocessableEntity)
		return
	case errors.Is(err, plugin.ErrBadSettingsSchema):
		http.Error(w, `{"error":`+jsonString(err.Error())+`}`, http.StatusBadRequest)
		return
	case isAny(err, packingRefusals), errors.Is(err, plugin.ErrBundleIdentity):
		http.Error(w, `{"error":"the bundle is not a valid parley bundle"}`, http.StatusBadRequest)
		return
	default:
		slog.Error("storing a catalog bundle", "error", err)
		http.Error(w, `{"error":"could not store the bundle"}`, http.StatusInternalServerError)
		return
	}
	name, version, _ := manifestIdentity(b.Manifest)
	out := catalogPlugin{Name: name, Versions: []catalogVersion{project(version, b.Digest, b.KeyID, b.Manifest, time.Now())}}
	// The identical bundle again is not an error, but nothing was added:
	// 200, and no audit row for a write that did not happen.
	if !added {
		writeJSON(w, http.StatusOK, out)
		return
	}
	a.auditPlugin(r, "plugin.catalog.upload", name+" "+version+" "+b.Digest+"/"+b.KeyID)
	writeJSON(w, http.StatusCreated, out)
}

func manifestIdentity(manifest []byte) (string, string, error) {
	var m struct{ Name, Version string }
	err := json.Unmarshal(manifest, &m)
	return m.Name, m.Version, err
}

// handleLoadedBundles names the bundles this pod has compiled, by digest and
// key id, so a curator can confirm every replica runs the same bytes. It is
// instance-wide and curator-only: which code runs where is not public.
func (a *app) handleLoadedBundles(w http.ResponseWriter, _ *http.Request) {
	loaded := []string{}
	if a.pluginHost != nil {
		loaded = a.pluginHost.LoadedBundles()
	}
	sort.Strings(loaded)
	writeJSON(w, http.StatusOK, map[string]any{"loaded": loaded})
}

func (a *app) handleRemoveBundle(w http.ResponseWriter, r *http.Request) {
	var choice struct {
		Digest string  `json:"digest"`
		KeyID  *string `json:"key_id"`
	}
	if err := decodeOptional(w, r, &choice); err != nil || choice.Digest == "" || choice.KeyID == nil {
		writeError(w, http.StatusBadRequest, "provide the bundle digest and key id")
		return
	}
	inUse := errors.New("bundle is still referenced")
	err := pgx.BeginFunc(r.Context(), a.pool, func(tx pgx.Tx) error {
		ctx := r.Context()
		if err := actorCheck(r)(ctx, tx); err != nil {
			return err
		}
		// Legacy installs have no digest FK. Serialize their writes with the reference check.
		if _, err := tx.Exec(ctx, "lock table plugin_installs in share mode"); err != nil {
			return err
		}
		var name, version string
		err := tx.QueryRow(ctx, `select name, version from plugin_bundles
			where digest = $1 and key_id = $2 and removed_at is null for update`, choice.Digest, *choice.KeyID).Scan(&name, &version)
		if err != nil {
			return err
		}
		var inUseByVersion bool
		if err := tx.QueryRow(ctx, `select exists (
			select 1 from plugin_installs where name = $1 and (version = $2 or pending_version = $2)
		) or exists (
			select 1 from plugin_bundles where name = $1 and version = $2
			and $3::text <> '' and key_id = '' and removed_at is null
		)`, name, version, *choice.KeyID).Scan(&inUseByVersion); err != nil {
			return err
		}
		if inUseByVersion {
			return inUse
		}
		// Changing the primary key makes the active, pending and history FKs
		// veto removal, including a concurrent pin of the original digest.
		_, err = tx.Exec(ctx, `update plugin_bundles set removed_at = now(), digest = 'removed:' || digest,
			archive = ''::bytea, manifest = '{}', wasm = ''::bytea, ui = null, slots = null
			where digest = $1 and key_id = $2`, choice.Digest, *choice.KeyID)
		if err != nil {
			var pgErr *pgconn.PgError
			if errors.As(err, &pgErr) && pgErr.Code == "23503" {
				return inUse
			}
			return err
		}
		return a.auditPluginTx(ctx, tx, r, "plugin.catalog.remove", name+" "+version+" "+choice.Digest+"/"+*choice.KeyID)
	})
	switch {
	case operatorRefused(w, err):
	case errors.Is(err, pgx.ErrNoRows):
		writeError(w, http.StatusNotFound, "no such bundle")
	case errors.Is(err, inUse):
		writeError(w, http.StatusConflict, "this version has an install, rollback history or an unsigned bundle to remove first")
	case err != nil:
		slog.Error("removing catalog bundle", "error", err)
		writeError(w, http.StatusInternalServerError, "could not remove the bundle")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}
