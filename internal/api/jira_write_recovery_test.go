package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"

	"github.com/lets-parley/parley/internal/plugin"
	"github.com/lets-parley/parley/internal/store"
)

const rotateRoomJiraGrant = `update jira_user_connections j
	set generation = gen_random_uuid(), grant_generation = gen_random_uuid()
	from sessions se join spaces sp on sp.id = se.space_id
	where se.id = $1 and j.org_id = sp.org_id and j.user_id = se.facilitator_id`

func jiraReview(t *testing.T, raw, story string) string {
	t.Helper()
	var body struct {
		Results []struct {
			StoryID  string `json:"storyId"`
			ReviewID string `json:"reviewId"`
		} `json:"results"`
	}
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatal(err)
	}
	for _, result := range body.Results {
		if result.StoryID == story && result.ReviewID != "" {
			return result.ReviewID
		}
	}
	t.Fatalf("no review ID for %s: %s", story, raw)
	return ""
}

func reviewJira(id, key, current string) string {
	return fmt.Sprintf(`,"review":{"reviewId":%q,"key":%q,"site":%q,"field":%q,"current":%s}`, id, key, jiraSite, jiraField, current)
}

func TestJiraWriteRecoveryRequiresReviewOnAnotherRouter(t *testing.T) {
	e := newJiraEnv(t)
	first, _, firstRoom := e.writeRoom(t)
	second, _, secondRoom := e.writeRoom(t)
	const key = "ABC-1"
	firstStory := e.story(t, firstRoom, key, "3", jiraSite)
	secondStory := e.story(t, secondRoom, key, "5", jiraSite)

	noBodiesLogged(t)
	rejectNextJiraPut(key, http.StatusInternalServerError)
	_, _, raw := e.write(t, firstRoom, first, writeBatch(writeItem(firstStory, key, "3")))
	if len(jiraPuts()) != 1 {
		t.Fatalf("expected a single ambiguous PUT: %s, puts %v", raw, jiraPuts())
	}
	e.srv.Close()
	replica := *e
	replica.srv = e.server(t)
	write := func(approval ...string) (jiraWriteResult, string) {
		t.Helper()
		code, got, raw := replica.write(t, secondRoom, second, writeBatch(writeItem(secondStory, key, "5", approval...)))
		if code != http.StatusOK {
			t.Fatalf("recovery HTTP status %d: %s", code, raw)
		}
		return got[secondStory], raw
	}
	wantPuts := 1
	assertReview := func(r jiraWriteResult, want *float64) {
		t.Helper()
		if r.Outcome != "uncertain" || r.Key != key || r.Site != jiraSite || r.Field != jiraField ||
			(r.Current == nil) != (want == nil) || want != nil && *r.Current != *want || len(jiraPuts()) != wantPuts {
			t.Fatalf("recovery did not return the live target for review: %+v, puts %v", r, jiraPuts())
		}
	}
	r, raw := write()
	assertReview(r, nil)
	id := jiraReview(t, raw, secondStory)
	before := replica.jiraCalls()
	if r, _ := write(reviewJira(id, "ABC-2", "null")); r.Outcome != "refused" || replica.jiraCalls() != before {
		t.Fatalf("review for a different issue reached Jira: %+v", r)
	}
	for _, otherApproval := range []string{
		confirmJira(key),
		replaceJira(key, 2),
		fmt.Sprintf(`,"retry":{"key":%q,"site":%q,"field":%q}`, key, jiraSite, jiraField),
	} {
		code, _, raw := replica.write(t, secondRoom, second, writeBatch(writeItem(secondStory, key, "5", reviewJira(id, key, "null"), otherApproval)))
		if code != http.StatusBadRequest || replica.jiraCalls() != before {
			t.Fatalf("mixed review approval reached Jira: %d %s", code, raw)
		}
	}
	missingCurrent := strings.Replace(reviewJira(id, key, "null"), `,"current":null`, "", 1)
	code, _, raw := replica.write(t, secondRoom, second, writeBatch(writeItem(secondStory, key, "5", missingCurrent)))
	if code != http.StatusBadRequest || replica.jiraCalls() != before {
		t.Fatalf("review with no observed value reached Jira: %d %s", code, raw)
	}

	setJira(key, 2)
	live := 2.0
	r, raw = write(reviewJira(id, key, "null"))
	assertReview(r, &live)
	fresh := jiraReview(t, raw, secondStory)
	r, _ = write(reviewJira(id, key, "2"))
	assertReview(r, &live)
	r, _ = write(replaceJira(key, 2))
	assertReview(r, &live)
	e.exec(t, rotateRoomJiraGrant, secondRoom)
	r, raw = write(reviewJira(fresh, key, "2"))
	assertReview(r, &live)
	approval := reviewJira(jiraReview(t, raw, secondStory), key, "2")
	rejectNextJiraPut(key, http.StatusBadRequest)
	if r, _ := write(approval); r.Outcome != "refused" || len(jiraPuts()) != 2 {
		t.Fatalf("reviewed write did not get a definite rejection: %+v, puts %v", r, jiraPuts())
	}
	wantPuts = 2
	r, raw = write(approval)
	assertReview(r, &live)
	approval = reviewJira(jiraReview(t, raw, secondStory), key, "2")
	if r, _ := write(approval); r.Outcome != "replaced" || len(jiraPuts()) != 3 {
		t.Fatalf("reviewed replacement: %+v, puts %v", r, jiraPuts())
	}
	if value, ok := jiraValue(key); !ok || value != 5 {
		t.Fatalf("reviewed replacement left Jira at %v (present: %v)", value, ok)
	}
	if r, _ := write(approval); r.Outcome != "refused" || len(jiraPuts()) != 3 {
		t.Fatalf("used approval was accepted again: %+v, puts %v", r, jiraPuts())
	}
}

func TestJiraWriteRecoveryIsScopedToOrganization(t *testing.T) {
	e := newJiraEnv(t)
	first, _, firstRoom := e.writeRoom(t)
	second, _, secondRoom := e.writeRoom(t)
	const key = "ABC-1"
	firstStory := e.story(t, firstRoom, key, "3", jiraSite)
	secondStory := e.story(t, secondRoom, key, "5", jiraSite)
	slug := "jira-recovery-" + randomSlugSuffix(t)
	orgID := newOrg(t, e.pool, slug)
	userID := userIDOf(t, e.srv, second)
	if err := (&store.Orgs{Pool: e.pool}).AddMember(context.Background(), orgID, userID, store.OrgRoleMember); err != nil {
		t.Fatal(err)
	}
	e.exec(t, "update spaces set org_id = $2 where id = (select space_id from sessions where id = $1)", secondRoom, orgID)
	resp, details := doJSON(t, e.srv, "POST", "/api/orgs/"+slug+"/jira/connect", "", second)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("connect another org: %d %v", resp.StatusCode, details)
	}
	authorize, err := url.Parse(details["url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	if resp := e.callback(t, "code=c&state="+url.QueryEscape(authorize.Query().Get("state")), append(resp.Cookies(), second)...); resp.StatusCode != http.StatusFound {
		t.Fatalf("connect another org callback: %d", resp.StatusCode)
	}
	e.exec(t, "update jira_user_connections set scopes = '{read:jira-work,write:issue:jira,offline_access}' where org_id = $1", orgID)

	firstBatch := writeBatch(writeItem(firstStory, key, "3"))
	rejectNextJiraPut(key, http.StatusInternalServerError)
	e.write(t, firstRoom, first, firstBatch)
	_, got, _ := e.write(t, secondRoom, second, writeBatch(writeItem(secondStory, key, "5")))
	if r := got[secondStory]; r.Outcome != "written" || len(jiraPuts()) != 2 {
		t.Fatalf("one org's unresolved write blocked another org: %+v, puts %v", r, jiraPuts())
	}
	_, got, _ = e.write(t, firstRoom, first, firstBatch)
	if r := got[firstStory]; r.Outcome != "uncertain" || r.Current == nil || *r.Current != 5 || len(jiraPuts()) != 2 {
		t.Fatalf("another org's verified write removed the recovery marker: %+v, puts %v", r, jiraPuts())
	}
}

func TestJiraWriteRecoverySurvivesGrantChangeDuringPut(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, room := e.writeRoom(t)
	const key = "ABC-1"
	story := e.story(t, room, key, "3", jiraSite)
	body := writeBatch(writeItem(story, key, "3"))
	changed := make(chan error, 1)
	onJiraFieldCall(t, func(r plugin.FetchRequest, key string) {
		if r.Method == http.MethodPut {
			ctx := context.Background()
			var desired float64
			err := e.pool.QueryRow(ctx, `select a.desired from jira_write_attempts a
				join spaces sp on sp.org_id = a.org_id and sp.jira_cloud_id = a.cloud_id and sp.jira_estimate_field = a.field_id
				join sessions se on se.space_id = sp.id where se.id = $1 and a.issue_key = $2`, room, key).Scan(&desired)
			switch {
			case err != nil:
				err = fmt.Errorf("write attempt was not visible from another connection during PUT: %w", err)
			case desired != 3:
				err = fmt.Errorf("write attempt desired %v, want 3", desired)
			default:
				_, err = e.pool.Exec(ctx, rotateRoomJiraGrant, room)
			}
			select {
			case changed <- err:
			default:
			}
		}
	})
	_, got, _ := e.write(t, room, ada, body)
	select {
	case err := <-changed:
		if err != nil {
			t.Fatal(err)
		}
	default:
		t.Fatal("grant change did not run")
	}
	if r := got[story]; r.Outcome != "try_again" || len(jiraPuts()) != 1 {
		t.Fatalf("a different grant verified the write: %+v, puts %v", r, jiraPuts())
	}
	var sent *float64
	if err := e.pool.QueryRow(context.Background(), "select jira_last_sent from stories where id = $1", story).Scan(&sent); err != nil || sent != nil {
		t.Fatalf("a different grant recorded a write baseline: %v, %v", sent, err)
	}
	setJira(key, 2)
	_, got, raw := e.write(t, room, ada, body)
	if r := got[story]; r.Outcome != "uncertain" || r.Current == nil || *r.Current != 2 || len(jiraPuts()) != 1 {
		t.Fatalf("grant change discarded the recovery marker: %+v, puts %v", r, jiraPuts())
	}
	jiraReview(t, raw, story)
}

func TestJiraWriteRecoveryReviewsEmptyAfterUnverifiedSuccess(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, room := e.writeRoom(t)
	const key = "STUCK-1"
	story := e.story(t, room, key, "3", jiraSite)
	body := writeBatch(writeItem(story, key, "3"))
	_, got, _ := e.write(t, room, ada, body)
	if r := got[story]; r.Outcome != "not_applied" || len(jiraPuts()) != 1 {
		t.Fatalf("unverified success: %+v, puts %v", r, jiraPuts())
	}
	_, got, raw := e.write(t, room, ada, body)
	if r := got[story]; r.Outcome != "uncertain" || r.Current != nil || len(jiraPuts()) != 1 {
		t.Fatalf("unverified success permitted a replay: %+v, puts %v", r, jiraPuts())
	}
	approval := reviewJira(jiraReview(t, raw, story), key, "null")
	_, got, _ = e.write(t, room, ada, writeBatch(writeItem(story, key, "3", approval)))
	if r := got[story]; r.Outcome != "not_applied" || len(jiraPuts()) != 2 {
		t.Fatalf("explicit approval of an empty field did not permit a write: %+v, puts %v", r, jiraPuts())
	}
}

func TestJiraWriteRecoveryKeepsVerifiedBaselineSeparate(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, room := e.writeRoom(t)
	const key = "ABC-1"
	story := e.story(t, room, key, "3", jiraSite)
	write := func(estimate string) jiraWriteResult {
		t.Helper()
		_, got, _ := e.write(t, room, ada, writeBatch(writeItem(story, key, estimate)))
		return got[story]
	}
	rejectNextJiraPut(key, http.StatusBadRequest)
	if r := write("3"); r.Outcome != "refused" || len(jiraPuts()) != 1 {
		t.Fatalf("definite rejection: %+v, puts %v", r, jiraPuts())
	}
	if r := write("3"); r.Outcome != "written" || len(jiraPuts()) != 2 {
		t.Fatalf("definite rejection left a recovery marker: %+v, puts %v", r, jiraPuts())
	}
	e.exec(t, "update stories set estimate = '5' where id = $1", story)
	if r := write("5"); r.Outcome != "replaced" || len(jiraPuts()) != 3 {
		t.Fatalf("verified success left a recovery marker: %+v, puts %v", r, jiraPuts())
	}

	e.exec(t, "update stories set estimate = '8' where id = $1", story)
	rejectNextJiraPut(key, http.StatusInternalServerError)
	write("8")
	if r := write("8"); r.Outcome != "uncertain" || r.Current == nil || *r.Current != 5 || len(jiraPuts()) != 4 {
		t.Fatalf("a previous verified value authorized replay: %+v, puts %v", r, jiraPuts())
	}
	setJira(key, 8)
	if r := write("8"); r.Outcome != "matched" || len(jiraPuts()) != 4 {
		t.Fatalf("reconciliation with live Jira: %+v, puts %v", r, jiraPuts())
	}
	e.exec(t, "update stories set estimate = '13' where id = $1", story)
	if r := write("13"); r.Outcome != "conflict" || r.Current == nil || *r.Current != 8 || len(jiraPuts()) != 4 {
		t.Fatalf("reconciliation left a marker or claimed the live number: %+v, puts %v", r, jiraPuts())
	}
}

func TestJiraWriteRecoveryReviewsMatchedSuccessor(t *testing.T) {
	e := newJiraEnv(t)
	ada, _, room := e.writeRoom(t)
	const key = "ABC-1"
	story := e.story(t, room, key, "3", jiraSite)
	write := func(estimate string, approval ...string) (jiraWriteResult, string) {
		t.Helper()
		_, got, raw := e.write(t, room, ada, writeBatch(writeItem(story, key, estimate, approval...)))
		return got[story], raw
	}
	rejectNextJiraPut(key, http.StatusInternalServerError)
	write("3")
	e.exec(t, "update stories set estimate = '5' where id = $1", story)
	r, raw := write("5")
	if r.Outcome != "uncertain" {
		t.Fatalf("first write uncertainty: %+v", r)
	}
	rejectNextJiraPut(key, http.StatusInternalServerError)
	if r, _ := write("5", reviewJira(jiraReview(t, raw, story), key, "null")); r.Outcome != "try_again" || len(jiraPuts()) != 2 {
		t.Fatalf("successor did not reach Jira: %+v, puts %v", r, jiraPuts())
	}
	setJira(key, 5)
	r, raw = write("5")
	if r.Outcome != "uncertain" || r.Current == nil || *r.Current != 5 || len(jiraPuts()) != 2 {
		t.Fatalf("a matching successor cleared the earlier uncertainty: %+v, puts %v", r, jiraPuts())
	}
	setJira(key, 2)
	_, raw = write("5")
	rejectNextJiraPut(key, http.StatusBadRequest)
	if r, _ := write("5", reviewJira(jiraReview(t, raw, story), key, "2")); r.Outcome != "refused" || len(jiraPuts()) != 3 {
		t.Fatalf("reviewed successor rejection: %+v, puts %v", r, jiraPuts())
	}
	setJira(key, 5)
	r, raw = write("5")
	if r.Outcome != "uncertain" {
		t.Fatalf("rejected successor discarded the earlier review requirement: %+v", r)
	}
	approval := reviewJira(jiraReview(t, raw, story), key, "5")
	if r, _ := write("5", approval); r.Outcome != "matched" || len(jiraPuts()) != 3 {
		t.Fatalf("reviewing the matching value issued another PUT: %+v, puts %v", r, jiraPuts())
	}
	if r, _ := write("5", approval); r.Outcome != "refused" || len(jiraPuts()) != 3 {
		t.Fatalf("the review did not clear the marker: %+v, puts %v", r, jiraPuts())
	}
}
