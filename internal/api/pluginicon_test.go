package api

import (
	"bytes"
	"crypto/ed25519"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/plugin/bundle"
	"github.com/lets-parley/parley/internal/store"
)

func TestSignedKindIcon(t *testing.T) {
	f := digestServer(t)
	f.bundle.AllowUnsigned = true
	name := newPluginName(t)
	kind := "board-" + name
	icon := func(w, h int) string {
		var buf bytes.Buffer
		if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, w, h))); err != nil {
			t.Fatal(err)
		}
		return base64.StdEncoding.EncodeToString(buf.Bytes())
	}
	valid := icon(128, 128)
	choice := func(ver int, artwork string, key ed25519.PrivateKey) string {
		t.Helper()
		caps := "[]"
		if ver == 2 {
			caps = `[{"capability":"log"}]`
		}
		manifest := fmt.Sprintf(`{"manifest":1,"kind":"plugin","name":%q,"version":"%d.0.0","capabilities":%s,"kinds":[{"kind":%q,"display":"Board","icon_png":%q}]}`, name, ver, caps, kind, artwork)
		data, err := bundle.Pack(map[string][]byte{"plugin.wasm": []byte("\x00asm")}, []byte(manifest), key)
		if err != nil {
			t.Fatal(err)
		}
		b, err := f.bundle.Insert(t.Context(), data, nil)
		if err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf(`"digest":%q,"key_id":%q`, b.Digest, b.KeyID)
	}
	unsigned := choice(3, valid, nil)
	if code, preview := f.post(t, "/preview", "{"+unsigned+"}"); code != 200 || preview["kinds"].([]any)[0].(map[string]any)["icon_png"] != nil {
		t.Fatalf("unsigned preview %d must omit artwork", code)
	}
	raw, err := base64.StdEncoding.DecodeString(valid)
	if err != nil {
		t.Fatal(err)
	}
	for i, bad := range []string{icon(129, 129), icon(1, 2), "invalid", base64.StdEncoding.EncodeToString([]byte("<svg/>")), base64.StdEncoding.EncodeToString(append(raw, make([]byte, 16<<10)...))} {
		c := choice(4+i, bad, f.priv)
		if code, _ := f.post(t, "/preview", "{"+c+"}"); code != 400 {
			t.Errorf("bad icon %d preview = %d", i, code)
		}
	}
	v1 := choice(1, base64.StdEncoding.EncodeToString(append(raw, 1, 2, 3)), f.priv)
	code, view := f.post(t, "/preview", "{"+v1+"}")
	if code != 200 || view["kinds"].([]any)[0].(map[string]any)["icon_png"] != valid {
		t.Fatalf("preview %d did not return normalized PNG", code)
	}
	code, view = f.post(t, "", `{"grantsAccepted":true,`+v1+"}")
	if code != 201 {
		t.Fatalf("install %d %v", code, view)
	}
	id := view["id"].(string)
	org := defaultOrgID(t, f.pool)
	trusted := bundle.KeyID(f.bundle.Trusted[0])
	check := func(orgID, want string) {
		t.Helper()
		opts, err := (&store.Sessions{Pool: f.pool}).OfferableKindOptions(t.Context(), orgID, trusted)
		if err != nil {
			t.Fatal(err)
		}
		for _, o := range opts {
			if o.Kind != kind {
				continue
			}
			data, err := json.Marshal(o)
			if err != nil {
				t.Fatal(err)
			}
			if want == "absent" || strings.Contains(string(data), "icon_png") != (want != "") || !strings.Contains(string(data), want) {
				t.Fatalf("unexpected kind option for %s", orgID)
			}
			return
		}
		if want != "absent" {
			t.Fatal("missing kind")
		}
	}
	check(org, valid)
	trusted = "revoked"
	check(org, "")
	trusted = bundle.KeyID(f.bundle.Trusted[0])
	check("00000000-0000-4000-8000-000000000001", "absent")
	v2 := choice(2, "", f.priv)
	code, view = f.post(t, "", `{"grantsAccepted":true,`+v2+"}")
	if code != 202 {
		t.Fatalf("pending %d", code)
	}
	check(org, valid)
	if code, _ := f.post(t, "/"+id+"/upgrade", approveBody(view)); code != 200 {
		t.Fatalf("approval %d", code)
	}
	check(org, "")
	if code, _ := f.post(t, "/"+id+"/rollback", "{"+v1+"}"); code != 200 {
		t.Fatalf("rollback %d", code)
	}
	check(org, valid)
	if code, _ := f.post(t, "/"+id+"/enabled", `{"enabled":false}`); code != 200 {
		t.Fatalf("disable %d", code)
	}
	check(org, "absent")
}
