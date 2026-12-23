// Package plugin holds the foundations a plugin host needs before it can
// exist: the installs and their capability grants, the event bus, the
// transactional outbox that carries events to plugins, namespaced key-value
// storage with a quota, encrypted secrets, and a job queue.
//
// No plugin code runs here. Nothing in this package executes WASM, opens a
// socket, or trusts anything a plugin says.
//
// # Delivery is at-least-once
//
// Core subscribers are in-process and synchronous, so the state broadcast a
// room depends on stays instant. Plugin subscribers go through the outbox: a
// row written inside the same transaction as the state change, drained later
// by a worker. That worker can crash between delivering and marking a row
// delivered, so **every plugin event handler must be idempotent** — handling
// the same event twice must reach the same result as handling it once.
package plugin

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Capabilities a grant can name. A grant of CapabilityEvents is also how a
// plugin subscribes: its scope is the event topic.
const (
	CapabilityEvents  = "events"
	CapabilitySecrets = "secrets"
)

// ErrNoSecretKey is returned when a plugin asks for the secrets capability on
// an instance with no encryption key configured. Refusing the install is the
// point: the alternative is storing the secret in the clear.
var ErrNoSecretKey = errors.New("plugin secrets are not available: no encryption key is configured")

// Store is the durable side of the plugin host.
type Store struct {
	Pool *pgxpool.Pool
	// Cipher encrypts plugin secrets at rest. Nil means secrets are
	// unavailable, not that they are stored in the clear.
	Cipher *Cipher
	// onChange runs after every committed lifecycle write — install, enable,
	// disable, upgrade, approval, uninstall. NewHost points it at
	// Host.OnChange, so a write reaches the registry whichever path made it.
	onChange func(ctx context.Context)
}

func (s *Store) changed(ctx context.Context) {
	if s.onChange != nil {
		s.onChange(ctx)
	}
}

// Grant is one capability an install is allowed to use, optionally narrowed to
// a scope. An empty scope is the whole capability.
type Grant struct {
	Capability string
	Scope      string
}

// Install is an installed plugin. It belongs to exactly one org: 0034 made
// that ownership a column, and it is what every administration lookup is
// scoped to.
type Install struct {
	ID         string
	OrgID      string
	Name       string
	Version    string
	Enabled    bool
	QuotaBytes int64
	// Bundle is the stored bundle this install is pinned to, nil for an
	// install made before the catalog that still runs from loose files.
	Bundle *BundleRef
	// PinnedTo is the raw pin, set even when stale. An install with any pin
	// only ever runs stored, trusted rows, never loose files.
	PinnedTo *BundleRef
}

// InstallRequest is what a caller asks to install.
type InstallRequest struct {
	// OrgID is the org the install belongs to. Admin.Install fills it in from
	// the org the request resolved to; there is no default, because an install
	// filed under the wrong org is the whole defect 0034 exists to close.
	OrgID      string
	Name       string
	Version    string
	Grants     []Grant
	QuotaBytes int64
	// Kinds are the session kinds the package declares it provides. They are
	// written in the install's own transaction, so a plugin is never installed
	// without them and never leaves rows behind a failed install.
	Kinds []KindDef
	// Bundle pins the install to one stored bundle. Nil is the deprecated
	// package.json path with no stored bundle behind it.
	Bundle *BundleRef
}

// Install records a plugin and its grants in one transaction, so a plugin is
// never installed without the grants it was approved with.
func (s *Store) Install(ctx context.Context, req InstallRequest) (Install, error) {
	return s.install(ctx, asHost, req)
}

func (s *Store) install(ctx context.Context, actor TxHook, req InstallRequest) (Install, error) {
	if err := checkGrants(s.Cipher, req.Name, req.Grants); err != nil {
		return Install{}, err
	}
	// Screened before the transaction opens, so a manifest declaring a name or
	// a verb the host will not accept is refused at install rather than
	// installing a ceremony that can never be dispatched.
	kinds, err := canonicalKinds(req.Kinds)
	if err != nil {
		return Install{}, err
	}
	req.Kinds = kinds

	var out Install
	err = writeAs(ctx, s.Pool, actor, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `
			insert into plugin_installs (org_id, name, version, kv_quota_bytes, bundle_digest, bundle_key_id)
			values ($1, $2, $3, $4, $5, $6)
			returning id, org_id, name, version, enabled, kv_quota_bytes`,
			req.OrgID, req.Name, req.Version, req.QuotaBytes, req.Bundle.digest(), req.Bundle.keyID(),
		).Scan(&out.ID, &out.OrgID, &out.Name, &out.Version, &out.Enabled, &out.QuotaBytes); err != nil {
			return fmt.Errorf("inserting install: %w", err)
		}
		out.Bundle = req.Bundle
		if err := recordPin(ctx, tx, out.ID, req.Bundle); err != nil {
			return err
		}
		if err := seedKinds(ctx, tx, req.OrgID, req.Name, req.Kinds); err != nil {
			return err
		}
		for _, g := range req.Grants {
			if _, err := tx.Exec(ctx, `
				insert into plugin_grants (install_id, capability, scope)
				values ($1, $2, $3)
				on conflict do nothing`, out.ID, g.Capability, g.Scope); err != nil {
				return fmt.Errorf("granting %s: %w", g.Capability, err)
			}
		}
		return nil
	})
	if err != nil {
		return Install{}, err
	}
	s.changed(ctx)
	return out, nil
}

// Prune drops events older than the retention window whose deliveries have all
// reached a terminal state, along with those deliveries. An outbox that never
// prunes is an unbounded table.
//
// An event still waiting on a delivery is left alone however old it is:
// dropping it would silently cancel work that was promised at-least-once.
// Deliveries that keep failing reach 'dead' rather than 'pending', so a broken
// subscriber cannot pin the table open forever.
func (s *Store) Prune(ctx context.Context, retain time.Duration) (int64, error) {
	tag, err := s.Pool.Exec(ctx, `
		delete from plugin_events e
		where e.created_at < now() - $1::interval
		  and not exists (
			select 1 from plugin_deliveries d
			where d.event_id = e.id and d.state = 'pending'
		  )`, retain.String())
	if err != nil {
		return 0, fmt.Errorf("pruning plugin events: %w", err)
	}
	return tag.RowsAffected(), nil
}

// RunRetention prunes past the retention window and reconciles the storage
// quota counters, on a ticker, until ctx is done.
//
// The reconciliation rides along with the prune rather than getting its own
// schedule: both are the same kind of work — the periodic pass that keeps a
// number nobody watches from quietly becoming wrong.
func (s *Store) RunRetention(ctx context.Context, retain, every time.Duration, log *slog.Logger) {
	runLoop(ctx, every, log, "plugin retention", func(ctx context.Context) error {
		pruned, err := s.Prune(ctx, retain)
		if err != nil {
			return err
		}
		drifted, err := s.ReconcileQuotas(ctx)
		if err != nil {
			return err
		}
		if (pruned > 0 || drifted > 0) && log != nil {
			log.Info("plugin retention pass", "events_pruned", pruned, "quota_counters_corrected", drifted)
		}
		return nil
	})
}
