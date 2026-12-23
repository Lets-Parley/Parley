package api

import (
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/plugin/bundle"
)

// The frame and the panel list read the same source as the host: a stored
// bundle outranks a file of the same name and version on disk.
func TestAStoredBundleIsServedOverTheDirectory(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	name := "stored" + randomSlugSuffix(t)
	dir := t.TempDir()
	for file, body := range map[string]string{".ui.js": "//from-disk", ".slots.json": `["panel"]`} {
		if err := os.WriteFile(filepath.Join(dir, name+"-1.0.0"+file), []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	data, err := bundle.Pack(map[string][]byte{
		"plugin.wasm": []byte("\x00asm"),
		"ui.js":       []byte("//from-table"),
		"slots.json":  []byte(`["room"]`),
	}, []byte(fmt.Sprintf(`{"name":%q,"version":"1.0.0","kinds":[{"kind":"retro","display":"Team Retro"}]}`, name)), priv)
	if err != nil {
		t.Fatal(err)
	}
	bundles := &plugin.BundleStore{Pool: pool, Dir: dir, Trusted: []ed25519.PublicKey{pub}}
	if _, err := bundles.Insert(ctx, data, nil); err != nil {
		t.Fatal(err)
	}
	installPlugin(t, pool, name, true)
	srv := testServerWith(t, pool, Options{AllowedOrigin: testOrigin, PluginBundles: bundles})

	resp, body := get(t, srv, "/plugin-ui/"+name+"/1.0.0")
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, "//from-table") {
		t.Fatalf("frame: got %d, want the stored ui.js (body %q)", resp.StatusCode, body)
	}

	dana := signup(t, srv, "Dana")
	createSpace(t, srv, "Alpha Squad", dana)
	sess := newPokerSession(t, srv, dana)
	req, _ := http.NewRequest("GET", srv.URL+panelsPath(sess), nil)
	req.AddCookie(dana)
	presp, err := srv.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer presp.Body.Close()
	var got bytes.Buffer
	got.ReadFrom(presp.Body)
	if !strings.Contains(got.String(), `"display":"Team Retro"`) {
		t.Fatalf("missing signed ceremony name: %s", got.String())
	}
	if want := fmt.Sprintf(`"name":%q`, name); !strings.Contains(got.String(), want) || !strings.Contains(got.String(), `"slots":["room"]`) {
		t.Fatalf("panels: want %s with the stored slots [\"room\"], got %s", want, got.String())
	}
}

func TestMultiKindPanelUsesThePluginSlug(t *testing.T) {
	f := digestServer(t)
	name := newPluginName(t)
	data, err := bundle.Pack(map[string][]byte{
		"plugin.wasm": []byte("\x00asm"),
		"ui.js":       []byte("//multi"),
	}, []byte(fmt.Sprintf(`{"name":%q,"version":"1.0.0","kinds":[{"kind":"notes","display":"Notes"},{"kind":"poll","display":"Poll"}]}`, name)), f.priv)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := f.bundle.Insert(t.Context(), data, nil); err != nil {
		t.Fatal(err)
	}
	installPlugin(t, f.pool, name, true)
	a := &app{pool: f.pool, bundles: f.bundle}
	panels, err := a.pluginPanels(t.Context(), defaultOrgID(t, f.pool), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range panels {
		if p.Name == name {
			if p.Display != "" {
				t.Fatalf("ambiguous ceremony label %q", p.Display)
			}
			return
		}
	}
	t.Fatalf("missing panel for %s", name)
}

func TestPinnedUIKeepsItsSigner(t *testing.T) {
	f := digestServer(t)
	f.bundle.AllowUnsigned = true
	name := newPluginName(t)
	data, err := bundle.Pack(map[string][]byte{
		"plugin.wasm": []byte("\x00asm"),
		"ui.js":       []byte("//original-ui"),
		"slots.json":  []byte(`["toolbar"]`),
	}, []byte(fmt.Sprintf(`{"manifest":1,"kind":"plugin","name":%q,"version":"1.0.0","capabilities":[],"kinds":[{"kind":%q,"display":"Unsigned"}]}`, name, name)), nil)
	if err != nil {
		t.Fatal(err)
	}
	b, err := f.bundle.Insert(t.Context(), data, nil)
	if err != nil {
		t.Fatal(err)
	}
	if code, view := f.post(t, "", fmt.Sprintf(`{"grantsAccepted":true,"digest":%q,"key_id":""}`, b.Digest)); code != http.StatusCreated {
		t.Fatalf("install %d %v", code, view)
	}
	f.store(t, name, "1.0.0", "[]")
	a := &app{pool: f.pool, bundles: f.bundle}
	panels, err := a.pluginPanels(t.Context(), defaultOrgID(t, f.pool), "")
	if err != nil {
		t.Fatal(err)
	}
	for _, p := range panels {
		if p.Name != name {
			continue
		}
		if p.Display != "" || p.Bundle != b.Digest+"/" || !containsSlot(p.Slots, "toolbar") {
			t.Fatalf("wrong panel %+v", p)
		}
		url := "/plugin-ui/" + name + "/1.0.0?bundle="
		if resp, body := get(t, f.srv, url+p.Bundle); resp.StatusCode != 200 || !strings.Contains(body, "//original-ui") {
			t.Fatalf("frame %d %s", resp.StatusCode, body)
		}
		if resp, _ := get(t, f.srv, "/plugin-ui/"+name+"/2.0.0?bundle="+p.Bundle); resp.StatusCode != 404 {
			t.Fatalf("wrong version returned %d", resp.StatusCode)
		}
		if resp, _ := get(t, f.srv, url+p.Bundle+"bad"); resp.StatusCode != 404 {
			t.Fatalf("wrong signer returned %d", resp.StatusCode)
		}
		return
	}
	t.Fatalf("missing panel for %s", name)
}
