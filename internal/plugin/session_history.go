package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/jackc/pgx/v5"

	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// sessionHistory exists only with a live grant. PreviousSession is empty
// when this room was not linked at creation or its predecessor was deleted.
type sessionHistory struct {
	PreviousSession string `json:"previousSession,omitempty"`
	Ended           bool   `json:"ended"`
}

// roomHistory returns only the host-selected link for this room. Recheck
// ownership and the grant on every call, including entry points other than
// the room's HTTP handler. No guest-supplied ID is used to look up history.
func (h *Host) roomHistory(ctx context.Context, installID string, sess store.Session) (*sessionHistory, error) {
	if sess.SpaceID == "" || sess.Kind == "" {
		return nil, nil
	}
	var history sessionHistory
	// The live-read equivalent of Store.State: no cache, so a revoked grant applies on the next call.
	err := h.Store.Pool.QueryRow(ctx, `
		select coalesce(previous.id::text, '')
		from plugin_installs i
		join plugin_grants g on g.install_id = i.id and g.capability = $5 and g.scope = ''
		join spaces sp on sp.id = $2 and sp.org_id = i.org_id
		join session_kinds k on k.kind = $3 and k.org_id = i.org_id and k.provider = i.name
		left join plugin_session_predecessors link on link.session_id = $4 and link.install_id = i.id
		left join sessions previous on previous.id = link.previous_session_id
			and previous.space_id = sp.id and previous.kind = k.kind
		where i.id = $1 and i.enabled`, installID, sess.SpaceID, sess.Kind, sess.ID, CapabilitySessionHistory).
		Scan(&history.PreviousSession)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("reading the plugin session predecessor: %w", err)
	}
	history.Ended = sess.EndedAt != nil
	return &history, nil
}

// Each projection comes from its own guest call. The history-aware call can
// supply Member only, even if its reply names an ordinary state as well.
type spaceMemberState struct {
	Public json.RawMessage
	Member json.RawMessage
}

func (s spaceMemberState) MarshalJSON() ([]byte, error)   { return s.Member.MarshalJSON() }
func (s spaceMemberState) ForGuest(func(string) bool) any { return s.Public }

// A state that stops redacting for guests must fail to compile, not leak.
var (
	_ session.GuestRedactor = spaceMemberState{}
	_ json.Marshaler        = spaceMemberState{}
)

func memberStateFromHistory(out []byte) json.RawMessage {
	var reply struct {
		Format string          `json:"format"`
		Member json.RawMessage `json:"spaceMemberState"`
	}
	if json.Unmarshal(out, &reply) != nil || reply.Format != "space-member-state-v1" ||
		len(reply.Member) == 0 || reply.Member[0] != '{' {
		return nil
	}
	return reply.Member
}
