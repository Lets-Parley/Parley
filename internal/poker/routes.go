package poker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/session"
	"github.com/lets-parley/parley/internal/store"
)

// actions is poker's dispatch table. Handlers revalidate mutable authority and
// session state inside the transaction that performs each write.
func actions() map[string]session.Action {
	return map[string]session.Action{
		"dependencies":    {Verb: http.MethodPost, Do: saveDependencies, FacilitatorOnly: true},
		"child":           {Verb: http.MethodPost, Do: addChild, FacilitatorOnly: true},
		"adopt":           {Verb: http.MethodPost, Do: adoptSplit, FacilitatorOnly: true},
		"undo-split":      {Verb: http.MethodPost, Do: undoSplit, FacilitatorOnly: true},
		"park-drafts":     {Verb: http.MethodPost, Do: parkDrafts, FacilitatorOnly: true},
		"leftover":        {Verb: http.MethodPost, Do: nameLeftover, FacilitatorOnly: true},
		"parent-estimate": {Verb: http.MethodPost, Do: answerParentEstimate, FacilitatorOnly: true},
		"remove-child":    {Verb: http.MethodPost, Do: removeChild, FacilitatorOnly: true},
		"restore-child":   {Verb: http.MethodPost, Do: restoreChild, FacilitatorOnly: true},
		"stories":         {Verb: http.MethodPost, Do: addStory, FacilitatorOnly: true},
		"add-and-deal":    {Verb: http.MethodPost, Do: addAndDeal, FacilitatorOnly: true},
		"select":          {Verb: http.MethodPost, Do: selectStory, FacilitatorOnly: true},
		"reveal":          {Verb: http.MethodPost, Do: reveal, FacilitatorOnly: true},
		"reset":           {Verb: http.MethodPost, Do: reset, FacilitatorOnly: true},
		"config":          {Verb: http.MethodPatch, Do: patchConfig, FacilitatorOnly: true},
		"story":           {Verb: http.MethodPatch, Do: patchStory, FacilitatorOnly: true},
		"vote":            {Verb: http.MethodPost, Do: vote},
	}
}

func decode(w http.ResponseWriter, r *http.Request, into any) bool {
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, into); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return false
	}
	return true
}

func committed(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	ac.Broadcast(r.Context(), ac.Session.ID)
	w.WriteHeader(http.StatusNoContent)
}

var (
	errInvalidEstimate   = errors.New("invalid estimate")
	errStoryNotInSession = errors.New("story not in session")
	errVotesRevealed     = errors.New("votes revealed")
	errNotCurrentStory   = errors.New("story not current")
	errSpectator         = errors.New("spectator")
	errInvalidVote       = errors.New("invalid vote")
	errStoryUnidentified = errors.New("story has neither ref nor title")
)

func writeMutationError(ctx context.Context, w http.ResponseWriter, err error, fallback string) {
	switch {
	case errors.Is(err, store.ErrNotFacilitator):
		http.Error(w, `{"error":"only the facilitator can do that"}`, http.StatusForbidden)
	case errors.Is(err, errRoundReview):
		http.Error(w, `{"error":"review this round before switching, restarting or saving"}`, http.StatusConflict)
	case errors.Is(err, store.ErrSessionEnded):
		http.Error(w, `{"error":"this session has ended"}`, http.StatusConflict)
	case errors.Is(err, store.ErrQuotaExceeded):
		http.Error(w, `{"error":"story limit reached for this session"}`, http.StatusConflict)
	default:
		httprequest.WriteServerError(ctx, w, err, fallback)
	}
}

// storyIn binds a story id from the request body to the session in the path.
// A story belonging to another session is not addressable under this path at
// all, so a mismatch reads the same as a story that does not exist. Without
// this, a member of two sessions could reach into either one from the other's
// URL and the path's authorization would say nothing about it.
func storyIn(ctx context.Context, pool *pgxpool.Pool, sessionID, storyID string) bool {
	var owner string
	if err := pool.QueryRow(ctx,
		"select session_id::text from stories where id = $1", storyID).Scan(&owner); err != nil {
		return false
	}
	return owner == sessionID
}

type storyRequest struct {
	roundReview
	Title       string `json:"title"`
	Notes       string `json:"notes"`
	Ref         string `json:"ref"`
	OperationID string `json:"operationId"`
}

func addStory(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	createStory(w, r, ac, false)
}

func addAndDeal(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	createStory(w, r, ac, true)
}

func createStory(w http.ResponseWriter, r *http.Request, ac session.ActionCtx, deal bool) {
	var body storyRequest
	if !decode(w, r, &body) {
		return
	}
	body.Title = strings.TrimSpace(body.Title)
	body.Ref = strings.TrimSpace(body.Ref)
	if msg := storyIdentityError(body.Title, body.Ref); msg != "" {
		http.Error(w, `{"error":"`+msg+`"}`, http.StatusBadRequest)
		return
	}
	// Characters, not bytes: the column's char_length check counts characters
	// and so does the client's maxLength.
	if utf8.RuneCountInString(body.Notes) > 2000 {
		http.Error(w, `{"error":"notes can be at most 2000 characters"}`, http.StatusBadRequest)
		return
	}
	if (deal || body.OperationID != "") && !operationName.MatchString(body.OperationID) {
		http.Error(w, `{"error":"invalid operationId"}`, http.StatusBadRequest)
		return
	}
	ctx := r.Context()
	var replayed bool
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(ctx, ac.Session.ID, ac.UserID, true, func(tx pgx.Tx, sess store.Session) error {
		var payload []byte
		if body.OperationID != "" {
			var err error
			payload, err = json.Marshal(struct {
				storyRequest
				Deal  bool
				Actor string
			}{body, deal, ac.UserID})
			if err != nil {
				return err
			}
			// A committed creation already consumed its quota and may have advanced the round.
			var same bool
			err = tx.QueryRow(ctx, "select creation_payload=$3::jsonb from stories where session_id=$1 and creation_operation=$2", sess.ID, body.OperationID, payload).Scan(&same)
			if err == nil {
				if !same {
					return errRoundReview
				}
				replayed = true
				return nil
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if deal {
			if err := checkFinished(ctx, tx, sess, body.roundReview); err != nil {
				return err
			}
		}
		if err := checkStoryLimit(ctx, tx, sess.ID, ac.StoryLimit, 1); err != nil {
			return err
		}
		var id string
		if err := tx.QueryRow(ctx, `
insert into stories(session_id,title,notes,ref,creation_operation,creation_payload,position)
values($1,$2,$3,$4,nullif($5,''),$6,(select coalesce(max(position),0)+1 from stories where session_id=$1))
returning id::text`, sess.ID, body.Title, body.Notes, body.Ref, body.OperationID, payload).Scan(&id); err != nil {
			return err
		}
		if deal {
			return dealStory(ctx, tx, sess, id)
		}
		_, err := tx.Exec(ctx, "update sessions set version=version+1 where id=$1", sess.ID)
		return err
	})
	if err != nil {
		writeMutationError(ctx, w, err, "could not add story")
		return
	}
	if replayed {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	committed(w, r, ac)
}

func checkStoryLimit(ctx context.Context, tx pgx.Tx, sessionID string, limit, n int) error {
	if limit == 0 {
		return nil
	}
	var count int
	if err := tx.QueryRow(ctx, "select count(*) from stories where session_id=$1", sessionID).Scan(&count); err != nil {
		return err
	}
	if count+n > limit {
		return &LimitError{Fit: max(limit-count, 0)}
	}
	return nil
}

// NewStory is one story to append to a session's queue.
// NewStory is a story to add. JiraCloudID and JiraKey are set only by the
// Jira import: the site the issue was read from and its key.
type NewStory struct{ Title, Notes, Ref, JiraCloudID, JiraKey string }

// LimitError is a batch that would pass the story limit; Fit is how many
// more the session can take.
type LimitError struct{ Fit int }

func (e *LimitError) Error() string { return fmt.Sprintf("only %d more stories fit", e.Fit) }
func (e *LimitError) Unwrap() error { return store.ErrQuotaExceeded }

// ValidStory is the story identity rule: a title or a ref, within bounds. It
// answers the message to show, or "".
func ValidStory(title, ref string) string { return storyIdentityError(title, ref) }

// InsertStories appends stories in one transaction, as the facilitator
// userID, all or nothing against limit (0 is unlimited). With skipKnownRefs,
// a story whose ref is already in the session, in any case, is skipped and its ref
// returned. The caller validates and broadcasts.
func InsertStories(ctx context.Context, pool *pgxpool.Pool, sessionID, userID string, limit int, stories []NewStory, skipKnownRefs bool) ([]string, error) {
	var skipped []string
	err := (&store.Sessions{Pool: pool}).WithActiveSession(ctx, sessionID, userID, true,
		func(tx pgx.Tx, _ store.Session) error {
			skipped = nil
			add := stories
			if skipKnownRefs {
				add = nil
				for _, st := range stories {
					var known bool
					if err := tx.QueryRow(ctx, "select exists(select 1 from stories where session_id = $1 and lower(ref) = lower($2))", sessionID, st.Ref).Scan(&known); err != nil {
						return err
					}
					if known {
						skipped = append(skipped, st.Ref)
						// Re-importing is a live Jira read, so it stamps a story
						// here that has no provenance yet. Existing provenance,
						// even from another site, is never replaced.
						if st.JiraKey != "" {
							if _, err := tx.Exec(ctx, "update stories set jira_cloud_id = $3, jira_key = $4 where session_id = $1 and lower(ref) = lower($2) and jira_cloud_id is null",
								sessionID, st.Ref, st.JiraCloudID, st.JiraKey); err != nil {
								return err
							}
						}
					} else {
						add = append(add, st)
					}
				}
			}
			if err := checkStoryLimit(ctx, tx, sessionID, limit, len(add)); err != nil {
				return err
			}
			for _, st := range add {
				if _, err := tx.Exec(ctx, `
				insert into stories (session_id, title, notes, ref, jira_cloud_id, jira_key, position)
				values ($1, $2, $3, $4, nullif($5, ''), nullif($6, ''), (select coalesce(max(position), 0) + 1 from stories where session_id = $1))`,
					sessionID, st.Title, st.Notes, st.Ref, st.JiraCloudID, st.JiraKey); err != nil {
					return err
				}
			}
			if len(add) == 0 {
				return nil
			}
			_, err := tx.Exec(ctx, "update sessions set version = version + 1 where id = $1", sessionID)
			return err
		})
	return skipped, err
}

// patchBody is the story edit's body; the story it edits travels in StoryID.
type patchBody struct {
	roundReview
	EndRound              bool     `json:"endRound"`
	AcceptanceMode        string   `json:"acceptanceMode"`
	ExpectedScopeRevision *int64   `json:"expectedScopeRevision"`
	ScopeRestart          bool     `json:"scopeRestart"`
	ExpectedRevision      *int64   `json:"expectedRevision"`
	StoryID               string   `json:"storyId"`
	Title                 *string  `json:"title"`
	Notes                 *string  `json:"notes"`
	Ref                   *string  `json:"ref"`
	Position              *float64 `json:"position"`
	Estimate              *string  `json:"estimate"`
}

func patchStory(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var body patchBody
	if !decode(w, r, &body) {
		return
	}
	if !storyIn(r.Context(), ac.Pool, ac.Session.ID, body.StoryID) {
		http.Error(w, `{"error":"no such story"}`, http.StatusNotFound)
		return
	}
	applyPatch(w, r, ac, body.StoryID, body)
}

func applyPatch(w http.ResponseWriter, r *http.Request, ac session.ActionCtx, storyID string, body patchBody) {
	var title *string
	if body.Title != nil {
		t := strings.TrimSpace(*body.Title)
		if utf8.RuneCountInString(t) > 200 {
			http.Error(w, `{"error":"title can be at most 200 characters"}`, http.StatusBadRequest)
			return
		}
		title = &t
	}
	if body.Notes != nil {
		if utf8.RuneCountInString(*body.Notes) > 2000 {
			http.Error(w, `{"error":"notes can be at most 2000 characters"}`, http.StatusBadRequest)
			return
		}
	}
	var ref *string
	if body.Ref != nil {
		trimmed := strings.TrimSpace(*body.Ref)
		if utf8.RuneCountInString(trimmed) > 40 {
			http.Error(w, `{"error":"a ticket reference can be at most 40 characters"}`, http.StatusBadRequest)
			return
		}
		ref = &trimmed
	}
	var estimate *string
	if body.Estimate != nil {
		est := strings.TrimSpace(*body.Estimate)
		estimate = &est
	}
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			var parent *string
			var revision, splitRevision int64
			var removed bool
			var role string
			if err := tx.QueryRow(r.Context(), `select parent_id::text, content_revision, split_revision, removed_at is not null, planning_role
				from stories where id=$1 and session_id=$2`, storyID, sess.ID).Scan(&parent, &revision, &splitRevision, &removed, &role); err != nil {
				return err
			}
			if removed {
				return errNotPlanning
			}
			if role == "context" && estimate != nil && (*estimate == "" || body.AcceptanceMode != "poker") {
				return errNotPlanning
			}
			if parent != nil || splitRevision > 0 {
				if err := checkSplitMembership(r.Context(), tx, sess, ac.UserID); err != nil {
					return err
				}
			}
			if (parent != nil || splitRevision > 0) && body.ExpectedRevision == nil {
				return errSplitConflict
			}
			if body.ExpectedRevision != nil && *body.ExpectedRevision != revision {
				return errSplitConflict
			}
			if parent != nil && title != nil && *title == "" {
				return errStoryUnidentified
			}
			var scope int64
			var haveTitle, haveNotes string
			var haveEstimate *string
			if err := tx.QueryRow(r.Context(), `select scope_revision,title,notes,estimate from stories where id=$1 and session_id=$2`, storyID, sess.ID).Scan(&scope, &haveTitle, &haveNotes, &haveEstimate); err != nil {
				return err
			}
			isEstimateChanged := estimate != nil && (haveEstimate == nil || *haveEstimate != *estimate) && !(haveEstimate == nil && *estimate == "")
			scopeChanged := (title != nil && *title != haveTitle) || (body.Notes != nil && *body.Notes != haveNotes)
			if scopeChanged && (parent != nil || splitRevision > 0) {
				if body.ScopeRestart {
					if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
						return err
					}
				}

				current, _, err := roundIdentity(r.Context(), tx, sess.ID)
				if err != nil {
					return err
				}
				if current == storyID {
					if estimate != nil {
						return errRoundReview
					}
					if !body.ScopeRestart {
						return errRoundReview
					}
					if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
						return err
					}
					if err := clearStoryRound(r.Context(), tx, storyID); err != nil {
						return err
					}
					if _, err := tx.Exec(r.Context(), `update sessions set revealed=false,poker_round_version=poker_round_version+1 where id=$1`, sess.ID); err != nil {
						return err
					}
					var cfg Config
					if err := json.Unmarshal(sess.Config, &cfg); err != nil {
						return err
					}
					if cfg.OpenVoting {
						if err := snapshotVoters(r.Context(), tx, sess, storyID); err != nil {
							return err
						}
					}
				}
				scope++
				if _, err := tx.Exec(r.Context(), `update stories set scope_revision=$2 where id=$1`, storyID, scope); err != nil {
					return err
				}
			}
			// Ref and title name the story between them, so an edit that
			// touches either is read and written as one step: checked before
			// anything is written, and applied by a single statement so the
			// row never passes through a transiently nameless state.
			if title != nil || ref != nil {
				var haveTitle, haveRef string
				if err := tx.QueryRow(r.Context(),
					"select title, ref from stories where id = $1", storyID).Scan(&haveTitle, &haveRef); err != nil {
					return err
				}
				if title != nil {
					haveTitle = *title
				}
				if ref != nil {
					haveRef = *ref
				}
				if haveTitle == "" && haveRef == "" {
					return errStoryUnidentified
				}
				if _, err := tx.Exec(r.Context(),
					// A changed ref naming another ticket drops the Jira provenance
					// and last sent value of the old one; a title edit keeps them.
					`update stories set title = $2, ref = $3,
						jira_cloud_id = case when upper(ref) <> upper($3::text) and upper(jira_key) is distinct from upper($3::text) then null else jira_cloud_id end,
						jira_key = case when upper(ref) <> upper($3::text) and upper(jira_key) is distinct from upper($3::text) then null else jira_key end,
						jira_last_sent = case when upper(ref) <> upper($3::text) and upper(jira_key) is distinct from upper($3::text) then null else jira_last_sent end,
						jira_write_baseline = case when upper(ref) <> upper($3::text) and upper(jira_key) is distinct from upper($3::text) then null else jira_write_baseline end
						where id = $1`, storyID, haveTitle, haveRef); err != nil {
					return err
				}
			}
			if body.Notes != nil {
				if _, err := tx.Exec(r.Context(), "update stories set notes = $2 where id = $1", storyID, *body.Notes); err != nil {
					return err
				}
			}
			if body.Position != nil {
				if _, err := tx.Exec(r.Context(), "update stories set position = $2 where id = $1", storyID, *body.Position); err != nil {
					return err
				}
			}
			if estimate != nil {
				if *estimate == "" {
					if _, err := tx.Exec(r.Context(), "update stories set estimate = null, status = 'pending', accepted_scope_revision=null, accepted_round_version=null, estimate_provenance=null where id = $1", storyID); err != nil {
						return err
					}
				} else {
					var cfg Config
					if err := json.Unmarshal(sess.Config, &cfg); err != nil {
						return fmt.Errorf("reading poker config: %w", err)
					}
					deck := cfg.ResolveDeck()
					if !deck.Has(*estimate) || isSpecial(*estimate) {
						return errInvalidEstimate
					}
					mode := body.AcceptanceMode
					if mode == "" {
						mode = "facilitator-set"
					}
					if mode != "facilitator-set" && mode != "poker" {
						return errInvalidEstimate
					}
					var acceptedRound *int64
					isEndingRound := false
					if mode == "poker" {
						if body.ExpectedRevision == nil || body.ExpectedScopeRevision == nil || *body.ExpectedScopeRevision != scope || !sess.Revealed {
							return errRoundReview
						}
						if err := checkRound(r.Context(), tx, sess, storyID, body.ExpectedRoundVersion); err != nil {
							return err
						}
						if body.ExpectedRoundVersion == nil {
							return errRoundReview
						}
						var hasVotes bool
						if err := tx.QueryRow(r.Context(), `select exists(select 1 from votes where story_id=$1)`, storyID).Scan(&hasVotes); err != nil {
							return err
						}
						if !hasVotes {
							return errRoundReview
						}
						acceptedRound = body.ExpectedRoundVersion
					} else {
						if body.ExpectedScopeRevision != nil && *body.ExpectedScopeRevision != scope {
							return errRoundReview
						}
						current, version, err := roundIdentity(r.Context(), tx, sess.ID)
						if err != nil {
							return err
						}
						// Saved over the revealed round on the table: record that round, as a
						// Poker acceptance does, so every client reads it as this round's save.
						if current == storyID && sess.Revealed {
							acceptedRound = &version
						}
						if current == storyID && !sess.Revealed {
							if !body.EndRound {
								return errRoundReview
							}
							if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
								return err
							}
							isEndingRound = true
						}
					}
					if _, err := tx.Exec(r.Context(), "update stories set estimate = $2, status = 'estimated',accepted_scope_revision=$3,accepted_round_version=$4,estimate_provenance=$5 where id = $1", storyID, *estimate, scope, acceptedRound, mode); err != nil {
						return err
					}
					if isEndingRound {
						if err := clearStoryRound(r.Context(), tx, storyID); err != nil {
							return err
						}
						if _, err := tx.Exec(r.Context(), `update sessions set current_story_id=null,revealed=false,poker_round_version=poker_round_version+1 where id=$1 and current_story_id=$2`, sess.ID, storyID); err != nil {
							return err
						}
					}
				}
			}
			if parent != nil && (isEstimateChanged || scopeChanged) {
				if err := flagStoryTotalForReview(r.Context(), tx, sess.ID, *parent); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(r.Context(), "update stories set content_revision=content_revision+1 where id=$1 and session_id=$2", storyID, sess.ID); err != nil {
				return err
			}
			_, err := tx.Exec(r.Context(), "update sessions set version = version + 1 where id = $1", sess.ID)
			return err
		})
	if errors.Is(err, errStoryUnidentified) {
		http.Error(w, `{"error":"a ticket needs a reference or a title"}`, http.StatusBadRequest)
		return
	}
	if errors.Is(err, errInvalidEstimate) {
		http.Error(w, `{"error":"an estimate has to be a card from this session's deck"}`, http.StatusBadRequest)
		return
	}
	if errors.Is(err, errSplitConflict) || errors.Is(err, errNotPlanning) || errors.Is(err, errSplitAccess) {
		writeSplitError(r, w, err)
		return
	}
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not update story")
		return
	}
	committed(w, r, ac)
}

func selectStory(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var body struct {
		roundReview
		FreshRound       bool   `json:"freshRound"`
		RequireFinished  bool   `json:"requireFinished"`
		KeepEstimate     bool   `json:"keepEstimate"`
		LeaveUnestimated bool   `json:"leaveUnestimated"`
		SwitchToChildren bool   `json:"switchToChildren"`
		StoryID          string `json:"storyId"`
	}
	if !decode(w, r, &body) {
		return
	}
	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			if body.LeaveUnestimated {
				if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
					return err
				}
				if body.ExpectedCurrentStoryID == nil || body.StoryID != *body.ExpectedCurrentStoryID {
					return errRoundReview
				}
				var canLeave bool
				if err := tx.QueryRow(r.Context(), `select (estimate is not null)=$3 and (planning_role='planning' or (planning_role='context' and parent_id is null)) and removed_at is null from stories where id=$1 and session_id=$2`, body.StoryID, sess.ID, body.KeepEstimate).Scan(&canLeave); err != nil {
					if errors.Is(err, pgx.ErrNoRows) {
						return errStoryNotInSession
					}
					return err
				}
				if !canLeave {
					return errNotPlanning
				}
				if err := checkSplitMembership(r.Context(), tx, sess, ac.UserID); err != nil {
					return err
				}
				_, err := tx.Exec(r.Context(), `update sessions set current_story_id=null,poker_round_version=poker_round_version+1,version=version+1 where id=$1`, sess.ID)
				return err
			}
			if body.RequireFinished {
				if err := checkFinished(r.Context(), tx, sess, body.roundReview); err != nil {
					return err
				}
			}
			var role string
			var removed bool
			if err := tx.QueryRow(r.Context(), "select planning_role,removed_at is not null from stories where id=$1 and session_id=$2", body.StoryID, sess.ID).Scan(&role, &removed); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return errStoryNotInSession
				}
				return err
			}
			isCommittedParent := role == "context"
			if (role != "planning" && !isCommittedParent) || removed {
				return errNotPlanning
			}
			var parent *string
			var splitRevision int64
			var hasVotes, currentSplit bool
			if err := tx.QueryRow(r.Context(), `select parent_id::text,split_revision,exists(select 1 from votes where story_id=$1),exists(select 1 from stories where id=(select current_story_id from sessions where id=$2) and session_id=$2 and (parent_id is not null or split_revision>0)) from stories where id=$1 and session_id=$2`, body.StoryID, sess.ID).Scan(&parent, &splitRevision, &hasVotes, &currentSplit); err != nil {
				return err
			}
			if parent != nil || splitRevision > 0 || currentSplit || body.ExpectedRoundVersion != nil || body.ExpectedCurrentStoryID != nil {
				if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
					return err
				}
			}
			if parent != nil || splitRevision > 0 {
				if err := checkSplitMembership(r.Context(), tx, sess, ac.UserID); err != nil {
					return err
				}
			}
			if parent != nil {
				if err := reviewEndingRoundOf(r.Context(), tx, sess, *parent, body.SwitchToChildren, body.roundReview); err != nil {
					return err
				}
				if hasVotes && !body.FreshRound {
					return errRoundReview
				}
				if body.FreshRound {
					if err := checkReviewedRound(r.Context(), tx, sess, body.roundReview); err != nil {
						return err
					}
					if err := clearStoryRound(r.Context(), tx, body.StoryID); err != nil {
						return err
					}
				}
			}
			if parent == nil && splitRevision > 0 {
				if hasVotes && !body.FreshRound {
					return errRoundReview
				}
				if body.FreshRound {
					if err := clearStoryRound(r.Context(), tx, body.StoryID); err != nil {
						return err
					}
				}
			}
			if isCommittedParent {
				if _, err := tx.Exec(r.Context(), `update stories set parent_estimate_answered_revision=split_revision where id=$1 and session_id=$2`, body.StoryID, sess.ID); err != nil {
					return err
				}
			}
			if parent == nil && !isCommittedParent {
				if _, err := tx.Exec(r.Context(), `update stories set drafts_parked=exists(select 1 from stories child
					where child.parent_id=$1 and child.removed_at is null and child.planning_role='proposed') where id=$1 and session_id=$2`, body.StoryID, sess.ID); err != nil {
					return err
				}
			}
			return dealStory(r.Context(), tx, sess, body.StoryID)
		})
	if errors.Is(err, errStoryNotInSession) {
		http.Error(w, `{"error":"that story is not in this session"}`, http.StatusBadRequest)
		return
	}
	if errors.Is(err, errNotPlanning) {
		writeSplitError(r, w, err)
		return
	}
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not select story")
		return
	}
	committed(w, r, ac)
}

func dealStory(ctx context.Context, tx pgx.Tx, sess store.Session, storyID string) error {
	tag, err := tx.Exec(ctx, `
				update sessions set current_story_id = $2, revealed = false,
				poker_round_version = poker_round_version + 1, version = version + 1
				where id = $1 and exists (select 1 from stories where id = $2 and session_id = $1)`,
		sess.ID, storyID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return errStoryNotInSession
	}
	if _, err := tx.Exec(ctx,
		"update stories set status = 'voting' where id = $1 and status = 'pending'", storyID); err != nil {
		return err
	}
	var cfg Config
	if err := json.Unmarshal(sess.Config, &cfg); err != nil {
		return fmt.Errorf("reading poker config: %w", err)
	}
	if !cfg.OpenVoting {
		return nil
	}
	// Inside the same transaction that put the story on the table, so
	// the round and the set of people it waits for begin together.
	return snapshotVoters(ctx, tx, sess, storyID)
}

// voteBody is the vote's body; the story it votes on travels in StoryID.
type voteBody struct {
	ExpectedRevealed     *bool  `json:"expectedRevealed"`
	ExpectedVoteCount    *int   `json:"expectedVoteCount"`
	ExpectedRoundVersion *int64 `json:"expectedRoundVersion"`
	StoryID              string `json:"storyId"`
	Value                string `json:"value"`
}

func vote(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var body voteBody
	if !decode(w, r, &body) {
		return
	}
	if !storyIn(r.Context(), ac.Pool, ac.Session.ID, body.StoryID) {
		http.Error(w, `{"error":"no such story"}`, http.StatusNotFound)
		return
	}
	castVote(w, r, ac, body.StoryID, body.Value, body.ExpectedRoundVersion)
}

func castVote(w http.ResponseWriter, r *http.Request, ac session.ActionCtx, storyID, value string, expected ...*int64) {
	// Read before the transaction opens: presence is a separate query, and
	// holding the session row lock across it serializes every other write.
	connected, err := ac.Presence.InSession(r.Context(), ac.Session.ID)
	if err != nil {
		// Fail towards not revealing, but say so: a presence query that keeps
		// failing means rounds silently stop opening on their own.
		slog.Error("could not read presence for auto-reveal", "session", ac.Session.ID, "error", err)
		connected = nil
	}

	err = (&store.Sessions{Pool: ac.Pool, ObserveCommit: ac.ObserveVoteCommit}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, false,
		func(tx pgx.Tx, sess store.Session) error {
			var version *int64
			if len(expected) > 0 {
				version = expected[0]
			}
			if err := checkRound(r.Context(), tx, sess, storyID, version); err != nil {
				return err
			}
			if sess.Revealed {
				return errVotesRevealed
			}
			var currentID string
			if err := tx.QueryRow(r.Context(),
				"select coalesce(current_story_id::text,'') from sessions where id = $1", sess.ID).Scan(&currentID); err != nil {
				return err
			}
			if currentID != storyID {
				return errNotCurrentStory
			}
			// Spectating is a property of a space member. A guest who joined
			// by signed link has no members row and is never a spectator: no
			// row means a plain participant, not a refusal.
			var spectator bool
			err := tx.QueryRow(r.Context(),
				"select spectator from members where space_id = $1 and user_id = $2",
				sess.SpaceID, ac.UserID).Scan(&spectator)
			if errors.Is(err, pgx.ErrNoRows) {
				spectator = false
			} else if err != nil {
				return fmt.Errorf("reading spectator flag: %w", err)
			} else if spectator {
				return errSpectator
			}
			var cfg Config
			if err := json.Unmarshal(sess.Config, &cfg); err != nil {
				return fmt.Errorf("reading poker config: %w", err)
			}
			deck := cfg.ResolveDeck()
			if !deck.Has(value) {
				return errInvalidVote
			}
			if _, err := tx.Exec(r.Context(), `
				insert into votes (story_id, user_id, value) values ($1, $2, $3)
				on conflict (story_id, user_id) do update set value = excluded.value`,
				storyID, ac.UserID, value); err != nil {
				return err
			}
			if err := maybeAutoReveal(r.Context(), tx, connected, sess, storyID); err != nil {
				return err
			}
			_, err = tx.Exec(r.Context(), "update sessions set version = version + 1 where id = $1", sess.ID)
			return err
		})
	switch {
	case errors.Is(err, errVotesRevealed):
		http.Error(w, `{"error":"votes are revealed — wait for the next round"}`, http.StatusConflict)
	case errors.Is(err, errNotCurrentStory):
		http.Error(w, `{"error":"voting is not open on this story"}`, http.StatusConflict)
	case errors.Is(err, errSpectator):
		http.Error(w, `{"error":"spectators cannot vote"}`, http.StatusConflict)
	case errors.Is(err, errInvalidVote):
		http.Error(w, `{"error":"that vote is not in this session's deck"}`, http.StatusConflict)
	case err != nil:
		writeMutationError(r.Context(), w, err, "could not record vote")
	default:
		committed(w, r, ac)
	}

}

// maybeAutoReveal opens the round when every eligible connected voter has cast.
// Callers are the vote path and a mid-session config toggle that turns the
// flag on — never presence changes, so a disconnect can shrink the denominator
// but can't reveal.
//
// The connected set comes from the presence store, which sees every replica.
// Counting only the clients attached here shrinks the denominator, and a
// shrunken denominator opens the round while the rest of the table still has
// votes to cast — the one thing hidden votes must never do. It is read by the
// caller before the transaction opens: reading it here would hold the session
// row lock across another query for no reason.
//
// Auto-reveal is opt-in via session config. Off (the default) leaves the
// facilitator Reveal as the only way to open the round.
func maybeAutoReveal(ctx context.Context, tx pgx.Tx, connected []string, sess store.Session, storyID string) error {
	var cfg Config
	if err := json.Unmarshal(sess.Config, &cfg); err != nil {
		return fmt.Errorf("reading poker config for auto-reveal: %w", err)
	}
	if !cfg.AutoReveal {
		return nil
	}
	if cfg.OpenVoting {
		// An open round waits for the people recorded when it opened, so
		// nobody has to be connected for the last vote to complete it. Only
		// the "everybody expected has voted" half is required: a vote from
		// somebody outside the snapshot — somebody who turned up after the
		// round opened — is a bonus, and must not hold the round shut.
		//
		// Departed members and revoked links are pruned when membership
		// changes (RemoveMember / Links.Revoke), so the vote path does not
		// rebuild the eligible set with per-row EXISTS probes. Expired links
		// have no mutation hook, so they are dropped here with a narrow join
		// on guests only. Spectators stay in round_voters so sitting back
		// down restores the wait; the completion check skips them live.
		if _, err := tx.Exec(ctx, `
			delete from round_voters rv
			using users u
			join session_links l on l.id = u.link_id
			where rv.story_id = $1 and rv.user_id = u.id
			and (l.revoked_at is not null or l.expires_at <= now())`, storyID); err != nil {
			return fmt.Errorf("dropping lapsed link guests from the round: %w", err)
		}
		var complete bool
		if err := tx.QueryRow(ctx, `
			select exists (
				select 1 from round_voters rv
				where rv.story_id = $1
				and not exists (
					select 1 from members m
					where m.space_id = $2 and m.user_id = rv.user_id and m.spectator)
			)
			and not exists (
				select rv.user_id from round_voters rv
				where rv.story_id = $1
				and not exists (
					select 1 from members m
					where m.space_id = $2 and m.user_id = rv.user_id and m.spectator)
				except select user_id from votes where story_id = $1)`,
			storyID, sess.SpaceID).Scan(&complete); err != nil || !complete {
			return err
		}
		_, err := tx.Exec(ctx, "update sessions set revealed = true where id = $1 and not revealed", sess.ID)
		return err
	}
	if len(connected) == 0 {
		return nil
	}
	var exact bool
	err := tx.QueryRow(ctx, `
		with eligible as (
			select user_id from members
			where space_id = $1 and not spectator and user_id::text = any($2)
			union
			-- A guest who joined by signed link has no members row and so no
			-- spectator flag: it votes like anybody else in the room, and the
			-- round is waiting on it like anybody else. Leaving it out both
			-- shrinks the denominator, revealing while it still has a vote to
			-- cast, and puts its vote outside eligible, which fails the
			-- "voters subset of eligible" half for as long as that vote stands.
			select u.id from users u
			join session_links l on l.id = u.link_id
			where l.session_id = $4 and u.id::text = any($2)
		), voters as (
			-- A vote left behind by somebody who has since sat out is not a
			-- vote the round is still holding: it stands outside eligible for
			-- good, so counting it would fail the "voters subset of eligible"
			-- half below forever, and nobody sitting out afterwards could ever
			-- complete the round.
			--
			-- Only a spectator's vote is dropped, and only because sitting out
			-- is a deliberate withdrawal from the round. A vote from somebody
			-- who has merely disconnected still counts, and still holds the
			-- round shut through that same half: a disconnect is not consent,
			-- and a table that has already part-voted must not be opened
			-- merely because the last person still connected has cast.
			select v.user_id from votes v
			where v.story_id = $3
			and not exists (
				select 1 from members m
				where m.space_id = $1 and m.user_id = v.user_id and m.spectator)
		)
		select exists (select 1 from eligible)
		and not exists (select user_id from eligible except select user_id from voters)
		and not exists (select user_id from voters except select user_id from eligible)`,
		sess.SpaceID, connected, storyID, sess.ID).Scan(&exact)
	if err != nil || !exact {
		return err
	}
	_, err = tx.Exec(ctx, "update sessions set revealed = true where id = $1 and not revealed", sess.ID)
	return err
}

// rosterChanged is the registry's seam for a change to who the session is
// waiting on: the spectator toggle is a core route, so poker reacts to it here
// rather than the core knowing what poker does with it. It runs inside the
// toggle's own transaction, so the reveal check sees the flag it just wrote —
// and the round completing is attributed to the person sitting out rather than
// surfacing later, out of nowhere, on somebody else's next vote.
func rosterChanged(ctx context.Context, tx pgx.Tx, sess store.Session, connected []string) error {
	if sess.Revealed {
		return nil
	}
	var storyID string
	if err := tx.QueryRow(ctx,
		"select coalesce(current_story_id::text,'') from sessions where id = $1", sess.ID).Scan(&storyID); err != nil {
		return fmt.Errorf("reading the current story: %w", err)
	}
	if storyID == "" {
		return nil
	}
	return maybeAutoReveal(ctx, tx, connected, sess, storyID)
}

// snapshotVoters records who an open round is waiting for: people who currently
// belong to the session and can still cast — members who are not spectators,
// or live link guests — most recent first, facilitator preferred, capped so a
// long-lived room cannot grow the expected set without bound.
//
// Not the space's members. A forty-member space runs five-person rounds, and a
// round that waits for the other thirty-five never completes at all — the bug
// this whole feature exists to avoid, reintroduced one layer down. Belonging
// to the session is the narrower question, and it is durable, so somebody who
// is away when the story goes on the table is still waited for.
//
// Membership is required at snapshot time: a departed member can linger in
// session_participants until RemoveMember clears them, and copying them back
// into round_voters would wedge every subsequent round.
//
// Re-selecting a story adds anybody new without disturbing the people already
// recorded, so a vote already cast never falls outside the set that is waited
// for. Rows that no longer belong to the session (capped out) or can no longer
// cast are dropped on the same pass, so an over-full room cannot keep
// appending forever via re-select either.
func snapshotVoters(ctx context.Context, tx pgx.Tx, sess store.Session, storyID string) error {
	if _, err := tx.Exec(ctx, `
		insert into round_voters (story_id, user_id)
		select $2::uuid, p.user_id from session_participants p
		where p.session_id = $3
		and (
			exists (
				select 1 from members m
				where m.space_id = $1 and m.user_id = p.user_id and not m.spectator)
			or exists (
				select 1 from users u
				join session_links l on l.id = u.link_id
				where u.id = p.user_id and l.session_id = $3
				and l.revoked_at is null and l.expires_at > now())
		)
		order by (p.user_id = (select facilitator_id from sessions where id = $3)) desc,
		         p.joined_at desc, p.user_id desc
		limit $4
		on conflict do nothing`, sess.SpaceID, storyID, sess.ID, store.ParticipantCap()); err != nil {
		return fmt.Errorf("recording the round's voters: %w", err)
	}
	// Cap churn drops older joiners from session_participants; without this
	// they would remain pending forever across re-select/reset.
	if _, err := tx.Exec(ctx, `
		delete from round_voters rv
		where rv.story_id = $1
		and not exists (
			select 1 from session_participants p
			where p.session_id = $2 and p.user_id = rv.user_id)`, storyID, sess.ID); err != nil {
		return fmt.Errorf("dropping capped-out voters from the round: %w", err)
	}
	// Departed members and dead links must not survive a re-snapshot even if a
	// stale participants row somehow remains. Spectators keep their members
	// row, so sitting back down still restores the wait.
	if _, err := tx.Exec(ctx, `
		delete from round_voters rv
		where rv.story_id = $1
		and not exists (
			select 1 from members m
			where m.space_id = $2 and m.user_id = rv.user_id)
		and not exists (
			select 1 from users u
			join session_links l on l.id = u.link_id
			where u.id = rv.user_id and l.session_id = $3
			and l.revoked_at is null and l.expires_at > now())`,
		storyID, sess.SpaceID, sess.ID); err != nil {
		return fmt.Errorf("dropping ineligible voters from the round: %w", err)
	}
	return nil
}

// patchConfig is a partial update: a key the body does not name keeps the
// value it has, so a client that knows about one option cannot silently reset
// another it has never heard of. An unknown key is refused rather than
// dropped — dropping it looks exactly like it applied.
func patchConfig(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var body map[string]json.RawMessage
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil && !errors.Is(err, io.EOF) {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	var autoReveal, openVoting, antics *bool
	for key, raw := range body {
		var into **bool
		switch key {
		case "autoReveal":
			into = &autoReveal
		case "openVoting":
			into = &openVoting
		case "antics":
			into = &antics
		default:
			http.Error(w, `{"error":"unknown config field"}`, http.StatusBadRequest)
			return
		}
		var on bool
		if err := json.Unmarshal(raw, &on); err != nil {
			http.Error(w, `{"error":"config options are true or false"}`, http.StatusBadRequest)
			return
		}
		*into = &on
	}
	if autoReveal == nil && openVoting == nil && antics == nil {
		// Nothing named, nothing to write: bumping the version would broadcast
		// a round of state to everybody for a change nobody made.
		w.WriteHeader(http.StatusNoContent)
		return
	}

	// Presence is read before the transaction for the same reason vote does:
	// maybeAutoReveal needs the connected set when enabling mid-round.
	connected, err := ac.Presence.InSession(r.Context(), ac.Session.ID)
	if err != nil {
		slog.Error("could not read presence for auto-reveal", "session", ac.Session.ID, "error", err)
		connected = nil
	}

	err = (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			var cfg Config
			if err := json.Unmarshal(sess.Config, &cfg); err != nil {
				return fmt.Errorf("reading poker config: %w", err)
			}
			opening := openVoting != nil && *openVoting && !cfg.OpenVoting
			if autoReveal != nil {
				cfg.AutoReveal = *autoReveal
			}
			if openVoting != nil {
				cfg.OpenVoting = *openVoting
			}
			if antics != nil {
				cfg.Antics = *antics
			}
			raw, err := json.Marshal(cfg)
			if err != nil {
				return fmt.Errorf("encoding poker config: %w", err)
			}
			if _, err := tx.Exec(r.Context(),
				"update sessions set config = $2, version = version + 1 where id = $1",
				sess.ID, raw); err != nil {
				return err
			}
			sess.Config = raw
			if sess.Revealed {
				return nil
			}
			var storyID string
			if err := tx.QueryRow(r.Context(),
				"select coalesce(current_story_id::text,'') from sessions where id = $1", sess.ID,
			).Scan(&storyID); err != nil {
				return err
			}
			if storyID == "" {
				return nil
			}
			// A round already on the table when open voting is switched on has
			// no recorded voters, and without them it could never complete on
			// its own.
			if opening {
				if err := snapshotVoters(r.Context(), tx, sess, storyID); err != nil {
					return err
				}
			}
			if !cfg.AutoReveal {
				return nil
			}
			return maybeAutoReveal(r.Context(), tx, connected, sess, storyID)
		})
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not update session config")
		return
	}
	committed(w, r, ac)
}

func reveal(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var b voteBody
	if r.Body != nil && r.ContentLength != 0 {
		if !decode(w, r, &b) {
			return
		}
	}

	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			return revealRound(r.Context(), tx, sess, b)
		})
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not reveal votes")
		return
	}
	committed(w, r, ac)
}

// reset starts a fresh round on the story already on the table, so it is a
// round boundary in its own right and the open round's roster is retaken here
// — the same reason selectStory takes one. Without it a story that was
// revealed before open voting was switched on reopens with nobody recorded,
// and a round with an empty roster can never complete on its own.
//
// snapshotVoters is additive (on conflict do nothing), so a round that already
// has a roster keeps every person in it and simply gains anybody who has
// joined since; a vote already cast can never fall outside the set.
func reset(w http.ResponseWriter, r *http.Request, ac session.ActionCtx) {
	var b voteBody
	if r.Body != nil && r.ContentLength != 0 {
		if !decode(w, r, &b) {
			return
		}
	}

	err := (&store.Sessions{Pool: ac.Pool}).WithActiveSession(r.Context(), ac.Session.ID, ac.UserID, true,
		func(tx pgx.Tx, sess store.Session) error {
			return resetRound(r.Context(), tx, sess, b)
		})
	if err != nil {
		writeMutationError(r.Context(), w, err, "could not reset votes")
		return
	}
	committed(w, r, ac)
}

// storyIdentityError reports why a story's ref/title pair is unusable, or "".
// Either field identifies the story on its own, so only a pair that is blank
// on both sides is rejected. It trims before judging, so whitespace is not
// mistaken for a name however the caller got here.
func storyIdentityError(title, ref string) string {
	title, ref = strings.TrimSpace(title), strings.TrimSpace(ref)
	switch {
	case title == "" && ref == "":
		return "a ticket needs a reference or a title"
	case utf8.RuneCountInString(title) > 200:
		return "a title can be at most 200 characters"
	case utf8.RuneCountInString(ref) > 40:
		return "a ticket reference can be at most 40 characters"
	}
	return ""
}
