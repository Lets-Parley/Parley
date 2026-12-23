package api

import (
	"bytes"
	"encoding/base64"
	"image/png"
)

// Decode the header before allocating pixels. Re-encoding drops ancillary
// chunks and trailing data before the image reaches the host page.
func kindIcon(encoded string) (string, bool) {
	const limit = 16 << 10
	if len(encoded) > base64.StdEncoding.EncodedLen(limit) {
		return "", false
	}
	data, err := base64.StdEncoding.Strict().DecodeString(encoded)
	if err != nil || len(data) > limit {
		return "", false
	}
	cfg, err := png.DecodeConfig(bytes.NewReader(data))
	if err != nil || cfg.Width != cfg.Height || cfg.Width > 128 {
		return "", false
	}
	img, err := png.Decode(bytes.NewReader(data))
	if err != nil {
		return "", false
	}
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil || buf.Len() > limit {
		return "", false
	}
	return base64.StdEncoding.EncodeToString(buf.Bytes()), true
}
