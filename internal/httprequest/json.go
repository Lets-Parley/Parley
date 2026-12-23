// Package httprequest holds the shared helpers for reading bounded JSON request
// bodies and reporting decode and server errors in a consistent HTTP response
// format.
package httprequest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
)

const MaxJSONBody = 64 << 10

func DecodeJSON(w http.ResponseWriter, r *http.Request, limit int64, into any) error {
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, limit))
	if err := decoder.Decode(into); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); errors.Is(err, io.EOF) {
		return nil
	} else if err != nil {
		return err
	}
	return fmt.Errorf("request body contains more than one JSON document")
}

// DecodeError returns the public status and message for a bounded JSON decoder.
func DecodeError(err error) (status int, message string) {
	var maxErr *http.MaxBytesError
	if errors.As(err, &maxErr) {
		return http.StatusRequestEntityTooLarge, "request body is too large"
	}
	return http.StatusBadRequest, "invalid JSON body"
}

// WriteDecodeError preserves the legacy response media type for existing callers.
func WriteDecodeError(w http.ResponseWriter, err error, fallback string) {
	status, message := DecodeError(err)
	if status == http.StatusRequestEntityTooLarge {
		fallback = fmt.Sprintf(`{"error":%q}`, message)
	}
	http.Error(w, fallback, status)
}

// WriteServerError logs err and answers 500 with message as the public error.
// ctx is the request's: when the client itself aborted the request that is not
// a server fault, so it is logged at DEBUG instead of ERROR.
func WriteServerError(ctx context.Context, w http.ResponseWriter, err error, message string) {
	level := slog.LevelError
	if errors.Is(err, context.Canceled) && ctx.Err() != nil {
		level = slog.LevelDebug
	}
	slog.Log(ctx, level, message, "error", err)
	http.Error(w, `{"error":"`+message+`"}`, http.StatusInternalServerError)
}
