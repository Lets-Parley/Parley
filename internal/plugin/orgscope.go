package plugin

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Installs belong to an org, and the administration surface reaches them
// through an Admin rather than through the Store.
//
// The Store's own methods take an install id and nothing else, because the
// host calls them on behalf of a plugin that is already running and has
// already been resolved. The operator routes are the opposite case: the id
// arrives in a URL somebody typed, and the only thing the middleware in front
// of them proves is that the caller administers the org named in *their own*
// path. Resolving that id against every install on the instance is what let an
// admin of one org uninstall another org's plugin, so the id is never resolved
// that way here: every lookup carries the org, and an install belonging to
// somebody else resolves to nothing at all.
//
// Nothing at all, rather than a refusal, is the deliberate part. A foreign id
// and an id that was never issued return the same ErrNoSuchInstall and the same
// 404, so the surface cannot be used to learn which ids exist in other orgs.

// ErrNoSuchInstall is returned for an install id this org does not own — which
// includes an id that does not exist anywhere. The two are indistinguishable on
// purpose.
var ErrNoSuchInstall = errors.New("no such plugin install")

// Admin is a Store scoped to one org.
type Admin struct {
	s     *Store
	orgID string
	actor TxHook
}

// InOrg scopes a store to one org's installs. actor reads the acting admin's
// role, and every write runs it first, inside its own transaction. An Admin
// with no actor can only read.
func (s *Store) InOrg(orgID string, actor TxHook) *Admin {
	return &Admin{s: s, orgID: orgID, actor: actor}
}

var errNoActor = errors.New("a plugin write needs an actor check")

// asHost is the actor of the Store's own write methods and of the boot import:
// this process, acting for nobody.
func asHost(context.Context, pgx.Tx) error { return nil }

// writeAs runs fn in a transaction that checks actor first. The check locks the
// org and the actor's membership, so it comes before any install row, and slow
// work (a compile, a signature, a plugin call) belongs before writeAs.
func writeAs(ctx context.Context, pool *pgxpool.Pool, actor TxHook, fn func(pgx.Tx) error) error {
	if actor == nil {
		return errNoActor
	}
	return pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		if err := actor(ctx, tx); err != nil {
			return err
		}
		return fn(tx)
	})
}

// Unscoped is the underlying store, for the reads that are not about one
// install — whether secrets are available at all, and so on.
func (a *Admin) Unscoped() *Store { return a.s }

var uuidLike = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// own resolves an install id inside this org. It is the guard: every method
// below calls it before it touches anything, and the mutating statements carry
// the org id a second time so that breaking either one is caught.
func (a *Admin) own(ctx context.Context, installID string) error {
	// A malformed id is not a database error to report, it is an id that was
	// never issued — same answer as a foreign one.
	if !uuidLike.MatchString(installID) {
		return ErrNoSuchInstall
	}
	var got string
	err := a.s.Pool.QueryRow(ctx,
		`select id from plugin_installs where id = $1 and org_id = $2`, installID, a.orgID).Scan(&got)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNoSuchInstall
	}
	if err != nil {
		return fmt.Errorf("resolving install %s: %w", installID, err)
	}
	return nil
}

// Installs lists this org's install ids, in name order.
func (a *Admin) Installs(ctx context.Context) ([]string, error) {
	rows, err := a.s.Pool.Query(ctx,
		`select id from plugin_installs where org_id = $1 order by name`, a.orgID)
	if err != nil {
		return nil, fmt.Errorf("listing installs: %w", err)
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, fmt.Errorf("reading an install id: %w", err)
		}
		out = append(out, id)
	}
	return out, rows.Err()
}

// State reads one of this org's installs.
func (a *Admin) State(ctx context.Context, installID string) (State, error) {
	if err := a.own(ctx, installID); err != nil {
		return State{}, err
	}
	return a.s.State(ctx, installID)
}

// ByName finds this org's install of a plugin. A name is unique inside an org
// and not across the instance, so another org running the same plugin is not
// this org's install of it.
func (a *Admin) ByName(ctx context.Context, name string) (State, bool, error) {
	var id string
	err := a.s.Pool.QueryRow(ctx,
		`select id from plugin_installs where org_id = $1 and name = $2`, a.orgID, name).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return State{}, false, nil
	}
	if err != nil {
		return State{}, false, fmt.Errorf("looking up install %q: %w", name, err)
	}
	state, err := a.s.State(ctx, id)
	if err != nil {
		return State{}, false, err
	}
	return state, true, nil
}

// Install records a plugin against this org.
func (a *Admin) Install(ctx context.Context, req InstallRequest) (Install, error) {
	req.OrgID = a.orgID
	return a.s.install(ctx, a.actor, req)
}

// Upgrade moves one of this org's installs to a new version.
func (a *Admin) Upgrade(ctx context.Context, installID, version string, want []Grant, kinds []KindDef) error {
	current, err := a.State(ctx, installID)
	if err != nil {
		return err
	}
	return a.UpgradeTo(ctx, current, version, want, kinds, nil)
}

// Pending returns the upgrade waiting on this org's operator.
func (a *Admin) Pending(ctx context.Context, installID string) (PendingUpgrade, bool, error) {
	if err := a.own(ctx, installID); err != nil {
		return PendingUpgrade{}, false, err
	}
	return a.s.Pending(ctx, installID)
}

// ApproveUpgrade puts a wider grant set into force for one of this org's
// installs.
func (a *Admin) ApproveUpgrade(ctx context.Context, current State) error {
	if err := a.own(ctx, current.Install.ID); err != nil {
		return err
	}
	return a.s.approveUpgrade(ctx, a.actor, current)
}

// SetEnabled turns one of this org's installs on or off.
func (a *Admin) SetEnabled(ctx context.Context, installID string, enabled bool) error {
	if err := a.own(ctx, installID); err != nil {
		return err
	}
	return a.s.setEnabled(ctx, a.actor, a.orgID, installID, enabled)
}

// BlockingSessions lists the kinds one of this org's installs provides that
// still have sessions.
func (a *Admin) BlockingSessions(ctx context.Context, installID string) ([]BlockingKind, error) {
	if err := a.own(ctx, installID); err != nil {
		return nil, err
	}
	return a.s.BlockingSessions(ctx, installID)
}

// Uninstall destroys one of this org's installs. See Store.uninstall for what
// that means and why it is one transaction.
func (a *Admin) Uninstall(ctx context.Context, installID string, inTx TxHook) error {
	if err := a.own(ctx, installID); err != nil {
		return err
	}
	return a.s.uninstall(ctx, a.actor, a.orgID, installID, inTx)
}
