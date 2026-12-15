// Package httprequest holds the shared helpers for reading bounded JSON request
// bodies and reporting decode errors in a consistent HTTP response format.
package httprequest

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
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
