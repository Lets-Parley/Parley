package api

import (
	"encoding/csv"
	"errors"
	"net/http"

	"github.com/lets-parley/parley/internal/session"
)

func (a *app) handleExportCSV(w http.ResponseWriter, r *http.Request) {
	sess := sessionFrom(r.Context())
	env, err := a.kinds.BuildExportEnvelope(r.Context(), a.pool, a.presence, a.sessions, sess.ID)
	if err != nil {
		http.Error(w, `{"error":"could not load session"}`, http.StatusInternalServerError)
		return
	}
	rows, err := a.kinds.CSVRows(r.Context(), env)
	if errors.Is(err, session.ErrNoCSV) {
		http.Error(w, `{"error":"this session kind has no export"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not export session")
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition",
		`attachment; filename="`+session.SanitizeFilename(sess.Title)+`.csv"`)
	cw := csv.NewWriter(w)
	cw.WriteAll(rows)
	cw.Flush()
}
