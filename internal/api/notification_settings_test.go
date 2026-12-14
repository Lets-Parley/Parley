package api

import (
	"net/http"
	"testing"
)

func TestNotificationSoundsRoundTripWithoutRotatingToken(t *testing.T) {
	srv := testServer(t)
	ada := signup(t, srv, "Ada")
	mel := signup(t, srv, "Mel")

	resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true}`, ada)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH /api/me/settings: got %d (%v)", resp.StatusCode, body)
	}
	if body["notificationSounds"] != true {
		t.Fatalf("notificationSounds = %v, want true", body["notificationSounds"])
	}
	for _, cookie := range resp.Cookies() {
		if cookie.Name == sessionCookie {
			t.Fatal("settings update rotated the session token")
		}
	}

	_, got := doJSON(t, srv, http.MethodGet, "/api/me", "", ada)
	if got["notificationSounds"] != true {
		t.Errorf("saved setting = %v, want true", got["notificationSounds"])
	}
	_, other := doJSON(t, srv, http.MethodGet, "/api/me", "", mel)
	if other["notificationSounds"] != false {
		t.Errorf("another user's setting = %v, want false", other["notificationSounds"])
	}

	resp, body = doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":false}`, ada)
	if resp.StatusCode != http.StatusOK || body["notificationSounds"] != false {
		t.Fatalf("disabling sounds: got %d, body %v", resp.StatusCode, body)
	}
}

func TestNotificationSoundsSurviveProfileChanges(t *testing.T) {
	srv := testServer(t)
	cookie := signup(t, srv, "Ada")
	if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true}`, cookie); resp.StatusCode != http.StatusOK {
		t.Fatalf("enable sounds: got %d (%v)", resp.StatusCode, body)
	}
	if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/avatar", `{"icon":"ada"}`, cookie); resp.StatusCode != http.StatusOK || body["notificationSounds"] != true {
		t.Fatalf("avatar update lost setting: got %d (%v)", resp.StatusCode, body)
	}
	resp, body := doJSON(t, srv, http.MethodPost, "/api/me", `{"name":"Ada Lovelace"}`, cookie)
	if resp.StatusCode != http.StatusOK || body["notificationSounds"] != true {
		t.Fatalf("rename lost setting: got %d (%v)", resp.StatusCode, body)
	}
}

func TestNotificationSettingsRequiresExplicitBooleanAndIdentity(t *testing.T) {
	srv := testServer(t)
	user := signup(t, srv, "Ada")
	for _, body := range []string{`{}`, `{"notificationSounds":null}`, `{"notificationSounds":"yes"}`} {
		if resp, _ := doJSON(t, srv, http.MethodPatch, "/api/me/settings", body, user); resp.StatusCode != http.StatusBadRequest {
			t.Errorf("body %s: got %d, want 400", body, resp.StatusCode)
		}
	}
	if resp, _ := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true}`, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Errorf("anonymous: got %d, want 401", resp.StatusCode)
	}
}

func TestAnnounceThrowsPersistsPerUserBesideSounds(t *testing.T) {
	srv := testServer(t)
	ada := signup(t, srv, "Ada")
	mel := signup(t, srv, "Mel")

	if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true}`, ada); resp.StatusCode != http.StatusOK {
		t.Fatalf("enabling sounds: got %d (%v)", resp.StatusCode, body)
	}
	resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"announceThrows":true}`, ada)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("PATCH announceThrows: got %d (%v)", resp.StatusCode, body)
	}
	if body["announceThrows"] != true || body["notificationSounds"] != true {
		t.Fatalf("response = %v, want announceThrows and notificationSounds both true", body)
	}
	_, got := doJSON(t, srv, http.MethodGet, "/api/me", "", ada)
	if got["announceThrows"] != true || got["notificationSounds"] != true {
		t.Errorf("saved = %v, want announceThrows and notificationSounds both true", got)
	}
	_, other := doJSON(t, srv, http.MethodGet, "/api/me", "", mel)
	if other["announceThrows"] != false {
		t.Errorf("another user's announceThrows = %v, want false", other["announceThrows"])
	}
	if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{}`, ada); resp.StatusCode != http.StatusBadRequest {
		t.Errorf("empty settings: got %d (%v), want 400", resp.StatusCode, body)
	}
}

func TestSettingsPatchIsAllOrNothing(t *testing.T) {
	srv := testServer(t)
	ada := signup(t, srv, "Ada")

	resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true,"announceThrows":true}`, ada)
	if resp.StatusCode != http.StatusOK || body["notificationSounds"] != true || body["announceThrows"] != true {
		t.Fatalf("two-field PATCH: got %d, body %v; want both true", resp.StatusCode, body)
	}
	for _, bad := range []string{
		`{"notificationSounds":false,"announceThrows":null}`,
		`{"notificationSounds":null,"announceThrows":false}`,
		`{"notificationSounds":false,"announceThrows":"no"}`,
	} {
		if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", bad, ada); resp.StatusCode != http.StatusBadRequest {
			t.Errorf("%s: got %d (%v), want 400", bad, resp.StatusCode, body)
		} else {
			checkJSONErrorHeaders(t, resp.Header)
		}
	}
	_, got := doJSON(t, srv, http.MethodGet, "/api/me", "", ada)
	if got["notificationSounds"] != true || got["announceThrows"] != true {
		t.Errorf("after refused PATCHes = %v, want both still true", got)
	}
}

// A save aimed at the account the client last saw is refused once the cookie
// names someone else, so a tab that has not caught up never writes there.
func TestNotificationSettingsRefusesAnotherAccount(t *testing.T) {
	srv := testServer(t)
	ada := signup(t, srv, "Ada")
	mel := signup(t, srv, "Mel")
	_, adaMe := doJSON(t, srv, http.MethodGet, "/api/me", "", ada)
	_, melMe := doJSON(t, srv, http.MethodGet, "/api/me", "", mel)

	resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"userId":"`+adaMe["id"].(string)+`","notificationSounds":true,"announceThrows":true}`, mel)
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("mismatched userId: got %d (%v), want 409", resp.StatusCode, body)
	}
	checkJSONErrorHeaders(t, resp.Header)
	for name, cookie := range map[string]*http.Cookie{"Ada": ada, "Mel": mel} {
		_, got := doJSON(t, srv, http.MethodGet, "/api/me", "", cookie)
		if got["notificationSounds"] != false || got["announceThrows"] != false {
			t.Errorf("%s after a refused save: notificationSounds = %v, announceThrows = %v, want false, false", name, got["notificationSounds"], got["announceThrows"])
		}
	}
	if resp, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"userId":"`+melMe["id"].(string)+`","notificationSounds":true}`, mel); resp.StatusCode != http.StatusOK || body["notificationSounds"] != true {
		t.Fatalf("matching userId: got %d (%v)", resp.StatusCode, body)
	}
}

// Every settings write bumps one per-user version, and every answer that
// carries the settings carries the version they were read at.
func TestSettingsVersionRisesWithEveryWrite(t *testing.T) {
	srv := testServer(t)
	ada := signup(t, srv, "Ada")
	mel := signup(t, srv, "Mel")
	version := func(body map[string]any) any { return body["settingsVersion"] }

	if _, got := doJSON(t, srv, http.MethodGet, "/api/me", "", ada); version(got) != float64(0) {
		t.Fatalf("fresh account settingsVersion = %v, want 0", version(got))
	}
	if _, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"announceThrows":true}`, ada); version(body) != float64(1) {
		t.Fatalf("first PATCH settingsVersion = %v, want 1", version(body))
	}
	if _, body := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"notificationSounds":true}`, ada); version(body) != float64(2) {
		t.Fatalf("second PATCH settingsVersion = %v, want 2", version(body))
	}
	if resp, _ := doJSON(t, srv, http.MethodPatch, "/api/me/settings", `{"userId":"someone-else","announceThrows":false}`, ada); resp.StatusCode != http.StatusConflict {
		t.Fatalf("mismatched userId: got %d, want 409", resp.StatusCode)
	}
	if _, got := doJSON(t, srv, http.MethodGet, "/api/me", "", ada); version(got) != float64(2) {
		t.Errorf("GET after a refused save: settingsVersion = %v, want 2", version(got))
	}
	if _, body := doJSON(t, srv, http.MethodPatch, "/api/me/avatar", `{"icon":"ada"}`, ada); version(body) != float64(2) {
		t.Errorf("avatar answer settingsVersion = %v, want 2", version(body))
	}
	if _, body := doJSON(t, srv, http.MethodPost, "/api/me", `{"name":"Ada L"}`, ada); version(body) != float64(2) {
		t.Errorf("rename answer settingsVersion = %v, want 2", version(body))
	}
	if _, other := doJSON(t, srv, http.MethodGet, "/api/me", "", mel); version(other) != float64(0) {
		t.Errorf("another user's settingsVersion = %v, want 0", version(other))
	}
}
