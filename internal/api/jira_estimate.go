package api

import (
	"errors"
	"log/slog"
	"net/http"
	"slices"

	"github.com/lets-parley/parley/internal/httprequest"
	"github.com/lets-parley/parley/internal/jira"
)

// ownerNumberFields lists the number fields on the owner's chosen Jira site,
// read through the owner's own connection. No connection or no chosen site
// is an empty list, not an error.
func (a *app) ownerNumberFields(r *http.Request) (jira.Status, []jira.Field, error) {
	p, _ := PrincipalFrom(r.Context())
	org := orgFrom(r.Context()).ID
	st, err := a.jira.Status(r.Context(), org, p.UserID)
	if err != nil || !st.Connected || st.CloudID == "" {
		return st, []jira.Field{}, err
	}
	fields, err := a.jira.NumberFields(r.Context(), org, p.UserID, st.CloudID)
	return st, fields, err
}

// handleGetJiraEstimateField answers the space's saved field and the fields
// the owner may pick from. Nothing is written to Jira.
func (a *app) handleGetJiraEstimateField(w http.ResponseWriter, r *http.Request) {
	var cloudID, fieldID *string
	if err := a.pool.QueryRow(r.Context(), "select jira_cloud_id, jira_estimate_field from spaces where id = $1 and org_id = $2",
		spaceFrom(r.Context()).ID, orgFrom(r.Context()).ID).Scan(&cloudID, &fieldID); err != nil {
		http.Error(w, `{"error":"could not load the space"}`, http.StatusInternalServerError)
		return
	}
	// A failed Jira read still answers the saved row, so the owner can see
	// and clear it; only the kind of failure is passed on, never Jira's body.
	st, fields, err := a.ownerNumberFields(r)
	jiraError := ""
	var rl *jira.RateLimitedError
	switch {
	case err == nil:
	case errors.Is(err, jira.ErrNotConnected):
		fields = []jira.Field{}
	case errors.Is(err, jira.ErrNeedsReconnect):
		jiraError = "reconnect"
	case errors.Is(err, jira.ErrAccessChanged):
		jiraError = "accessChanged"
	case errors.As(err, &rl):
		jiraError = "busy"
	default:
		slog.Warn("jira field list failed", "reason", err.Error())
		jiraError = "unavailable"
	}
	if jiraError != "" {
		fields = []jira.Field{}
	}
	// The saved site's name, when it is one of the owner's sites.
	savedSite := ""
	for _, s := range st.Sites {
		if cloudID != nil && s.ID == *cloudID {
			savedSite = s.Name
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"cloudId": cloudID, "fieldId": fieldID, "siteId": st.CloudID, "savedSiteName": savedSite, "fields": fields, "jiraError": jiraError})
}

// handlePutJiraEstimateField saves a field from the owner's live list, on the
// owner's chosen site; an empty fieldId clears it. The client's id is only
// trusted once Jira lists it.
func (a *app) handlePutJiraEstimateField(w http.ResponseWriter, r *http.Request) {
	var body struct {
		FieldID string `json:"fieldId"`
	}
	if err := httprequest.DecodeJSON(w, r, httprequest.MaxJSONBody, &body); err != nil {
		httprequest.WriteDecodeError(w, err, `{"error":"invalid JSON body"}`)
		return
	}
	var cloudID, fieldID *string
	if body.FieldID != "" {
		st, fields, err := a.ownerNumberFields(r)
		if err != nil {
			writeJiraError(w, err)
			return
		}
		site := st.CloudID
		if site == "" {
			writeJiraError(w, jira.ErrNotConnected)
			return
		}
		if !slices.ContainsFunc(fields, func(f jira.Field) bool { return f.ID == body.FieldID }) {
			http.Error(w, `{"error":"not a number field on your Jira site"}`, http.StatusBadRequest)
			return
		}
		cloudID, fieldID = &site, &body.FieldID
	}
	if _, err := a.pool.Exec(r.Context(), "update spaces set jira_cloud_id = $3, jira_estimate_field = $4 where id = $1 and org_id = $2",
		spaceFrom(r.Context()).ID, orgFrom(r.Context()).ID, cloudID, fieldID); err != nil {
		http.Error(w, `{"error":"could not save the estimate field"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"cloudId": cloudID, "fieldId": fieldID})
}
