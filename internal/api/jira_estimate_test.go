package api

import (
	"context"
	"net/http"
	"net/url"
	"testing"

	"github.com/lets-parley/parley/internal/store"
)

// Import stamps the site and key; a typed story has none; re-importing a
// key already in the room stamps the story that is there.
func TestJiraImportStampsProvenance(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	if resp, _ := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/actions/stories", `{"title":"Typed","ref":"ABC-2"}`, ada); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("typed story: %d", resp.StatusCode)
	}
	if resp, _ := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/actions/stories", `{"title":"Other","ref":"XYZ-9"}`, ada); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("typed story: %d", resp.StatusCode)
	}
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/import", boundImport(`{"keys":["ABC-1","ABC-2"]}`, e.searchBinding(t, id, ada)), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(1) {
		t.Fatalf("import: %d %v", resp.StatusCode, body)
	}
	want := map[string]string{"ABC-1": jiraSite + "/ABC-1", "ABC-2": jiraSite + "/ABC-2", "XYZ-9": "/"}
	for ref, w := range want {
		var got string
		if err := e.pool.QueryRow(context.Background(), "select coalesce(jira_cloud_id, '') || '/' || coalesce(jira_key, '') from stories where session_id = $1 and ref = $2", id, ref).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != w {
			t.Errorf("%s provenance = %q, want %q", ref, got, w)
		}
	}
}

func TestJiraEstimateFieldOwnerOnly(t *testing.T) {
	e := newJiraEnv(t)
	ada, bob, id := e.jiraRoom(t)
	var slug string
	if err := e.pool.QueryRow(context.Background(), "select sp.slug from sessions s join spaces sp on sp.id = s.space_id where s.id = $1", id).Scan(&slug); err != nil {
		t.Fatal(err)
	}
	path := "/api/orgs/" + store.DefaultOrgSlug + "/spaces/" + slug + "/jira-estimate-field"

	resp, body := doJSON(t, e.srv, "GET", path, "", ada)
	fields, _ := body["fields"].([]any)
	if resp.StatusCode != http.StatusOK || len(fields) != 2 || body["fieldId"] != nil || body["siteId"] != jiraSite {
		t.Fatalf("owner GET: %d %v", resp.StatusCode, body)
	}
	if resp, _ := doJSON(t, e.srv, "PUT", path, `{"fieldId":"customfield_10020"}`, ada); resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("non-number field: %d", resp.StatusCode)
	}
	if resp, body := doJSON(t, e.srv, "PUT", path, `{"fieldId":"customfield_10026"}`, ada); resp.StatusCode != http.StatusOK {
		t.Fatalf("owner PUT: %d %v", resp.StatusCode, body)
	}
	var cloud, field string
	if err := e.pool.QueryRow(context.Background(), "select jira_cloud_id, jira_estimate_field from spaces where slug = $1", slug).Scan(&cloud, &field); err != nil {
		t.Fatal(err)
	}
	if cloud != jiraSite || field != "customfield_10026" {
		t.Fatalf("saved %q %q", cloud, field)
	}

	// A member who is not an owner.
	for _, m := range []string{"GET", "PUT"} {
		if resp, _ := doJSON(t, e.srv, m, path, `{"fieldId":""}`, bob); resp.StatusCode != http.StatusForbidden {
			t.Errorf("non-owner %s: %d", m, resp.StatusCode)
		}
	}
	// A foreign org: the same slug answers 404.
	other := "jira-est-" + randomSlugSuffix(t)
	newOrg(t, e.pool, other)
	for _, m := range []string{"GET", "PUT"} {
		if resp, _ := doJSON(t, e.srv, m, "/api/orgs/"+other+"/spaces/"+slug+"/jira-estimate-field", `{"fieldId":""}`, ada); resp.StatusCode != http.StatusNotFound {
			t.Errorf("foreign org %s: %d", m, resp.StatusCode)
		}
	}
	// A link guest into the space's room.
	_, minted := mintLink(t, e.srv, id, ada)
	token, _ := minted["token"].(string)
	_, _, guest := redeem(t, e.srv, token, "Gus")
	if guest == nil {
		t.Fatal("no guest")
	}
	for _, m := range []string{"GET", "PUT"} {
		if resp, _ := doJSON(t, e.srv, m, path, `{"fieldId":""}`, guest); resp.StatusCode != http.StatusForbidden {
			t.Errorf("link guest %s: %d", m, resp.StatusCode)
		}
	}
	// Still unchanged after every refusal.
	_ = e.pool.QueryRow(context.Background(), "select jira_estimate_field from spaces where slug = $1", slug).Scan(&field)
	if field != "customfield_10026" {
		t.Fatalf("a refused caller changed the field to %q", field)
	}
	// Clearing.
	if resp, _ := doJSON(t, e.srv, "PUT", path, `{"fieldId":""}`, ada); resp.StatusCode != http.StatusOK {
		t.Fatalf("clear: %d", resp.StatusCode)
	}
}

// No connection: the list is empty, not an error.
func TestJiraEstimateFieldEmptyWithoutConnection(t *testing.T) {
	e := newJiraEnv(t)
	cy, _ := e.member(t, "cy")
	_, sp := createSpace(t, e.srv, "No Jira "+randomSlugSuffix(t), cy)
	resp, body := doJSON(t, e.srv, "GET", "/api/orgs/"+store.DefaultOrgSlug+"/spaces/"+url.PathEscape(sp["slug"].(string))+"/jira-estimate-field", "", cy)
	if fields, ok := body["fields"].([]any); resp.StatusCode != http.StatusOK || !ok || len(fields) != 0 {
		t.Fatalf("no connection: %d %v", resp.StatusCode, body)
	}
}

// A re-import never replaces provenance a story already has, even from
// another site; the key is still reported as skipped.
func TestJiraReimportKeepsOtherSiteProvenance(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	const other = "22222222-2222-4222-8222-222222222222"
	if _, err := e.pool.Exec(context.Background(), `insert into stories (session_id, title, ref, jira_cloud_id, jira_key, position)
		values ($1, 'Elsewhere', 'ABC-1', $2, 'ABC-1', 1)`, id, other); err != nil {
		t.Fatal(err)
	}
	resp, body := doJSON(t, e.srv, "POST", "/api/sessions/"+id+"/jira/import", boundImport(`{"keys":["ABC-1"]}`, e.searchBinding(t, id, ada)), ada)
	if resp.StatusCode != http.StatusOK || body["imported"] != float64(0) || len(body["skipped"].([]any)) != 1 {
		t.Fatalf("re-import: %d %v", resp.StatusCode, body)
	}
	var got string
	_ = e.pool.QueryRow(context.Background(), "select jira_cloud_id from stories where session_id = $1 and ref = 'ABC-1'", id).Scan(&got)
	if got != other {
		t.Fatalf("provenance replaced: %q", got)
	}
}

// A failed Jira read still answers the saved field, so it can be cleared.
func TestJiraEstimateFieldSurvivesJiraFailure(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, id := e.jiraRoom(t)
	var slug string
	if err := e.pool.QueryRow(context.Background(), "update spaces set jira_cloud_id = $2, jira_estimate_field = 'customfield_10026' where id = (select space_id from sessions where id = $1) returning slug", id, jiraSite).Scan(&slug); err != nil {
		t.Fatal(err)
	}
	path := "/api/orgs/" + store.DefaultOrgSlug + "/spaces/" + slug + "/jira-estimate-field"
	check := func(name, want string) {
		t.Helper()
		resp, body := doJSON(t, e.srv, "GET", path, "", ada)
		if resp.StatusCode != http.StatusOK || body["fieldId"] != "customfield_10026" || body["jiraError"] != want || len(body["fields"].([]any)) != 0 {
			t.Errorf("%s: %d %v", name, resp.StatusCode, body)
		}
	}
	fieldListStatus.Store(500)
	t.Cleanup(func() { fieldListStatus.Store(0) })
	check("failing fetch", "unavailable")
	fieldListStatus.Store(0)
	_, me := doJSON(t, e.srv, "GET", "/api/me", "", ada)
	if _, err := e.pool.Exec(context.Background(), "update jira_user_connections set needs_reconnect = true where user_id = $1", me["id"]); err != nil {
		t.Fatal(err)
	}
	check("needs reconnect", "reconnect")
}
