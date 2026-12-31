package api

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestBoardDisabledFlag(t *testing.T) {
	r, fac, _ := newBoard(t, "Disabled marker")
	for _, disabled := range []bool{false, true} {
		if disabled {
			r.srv = testServerWith(t, r.pool, Options{AllowedOrigin: testOrigin})
		}
		_, out := doJSON(t, r.srv, "GET", "/api/sessions/"+r.id, "", fac)
		value, _ := out["state"].(map[string]any)["disabled"].(bool)
		if value != disabled {
			t.Fatalf("disabled=%v, want %v", value, disabled)
		}
	}
}

func TestBoardGuardedRetry(t *testing.T) {
	r, fac, _ := newBoard(t, "Retry guard")
	first := r.apply(fac, 200, "", noteOp(1))
	move := op("move", 1, `,"x":4,"y":8`)
	plain := fmt.Sprintf(`{"batch_id":%q,"ops":[%s]}`, boardID(222), move)
	retry := strings.Replace(plain, "{", fmt.Sprintf(`{"retryAtVersion":%v,`, first["version"]), 1)
	receipt := r.send(fac, "apply", plain, 200, "")
	r.apply(fac, 200, "", op("move", 1, `,"x":20,"y":30`))
	if out := r.send(fac, "apply", retry, 200, ""); !reflect.DeepEqual(out, receipt) {
		t.Fatalf("retry = %v, want %v", out, receipt)
	}
	r.exec(`insert into board_batches (session_id, actor_id, batch_id, request_hash, result)
 select $1, facilitator_id, gen_random_uuid(), '', '{}' from sessions, generate_series(1,1000) where id=$1`)
	r.apply(fac, 200, "", op("move", 1, `,"x":20,"y":35`))
	r.send(fac, "apply", retry, 409, "stale")
	if x := r.elements(fac)[1].X; x != 20 {
		t.Fatalf("retried move overwrote x: %v", x)
	}
	v, _ := r.read(fac)
	r.send(fac, "apply", strings.Replace(plain, "{", fmt.Sprintf(`{"retryAtVersion":%v,`, v), 1), 200, "")
}

func guardedBody(t *testing.T, batch int, receipt map[string]any, regroup string, ops ...string) string {
	t.Helper()
	rows, err := json.Marshal(receipt["elements"])
	if err != nil {
		t.Fatal(err)
	}
	return fmt.Sprintf(`{"batch_id":%q,"ops":[%s],"guard":{"version":%v,"elements":%s%s}}`, boardID(batch), strings.Join(ops, ","), receipt["version"], rows, regroup)
}

func TestBoardGuardedDelete(t *testing.T) {
	r, fac, guest := newBoard(t, "Delete guard")
	first := r.apply(fac, 200, "", noteOp(1))
	r.apply(guest, 200, "", noteOp(2), arrowOp(3, 1, 2))
	body := guardedBody(t, 221, first, "", op("delete", 1, ""))
	r.send(fac, "apply", body, 409, "stale")
	if got := len(r.elements(fac)); got != 3 {
		t.Fatalf("guarded delete left %d elements", got)
	}
	r.apply(guest, 200, "", op("delete", 3, ""))
	r.send(fac, "apply", body, 200, "")
	r.send(fac, "apply", body, 200, "")
	r.send(fac, "apply", strings.Replace(body, `"gen":1`, `"gen":2`, 1), 409, "batch_reused")
}

func TestBoardGuardedRestore(t *testing.T) {
	r, fac, guest := newBoard(t, "Section undo")
	r.apply(fac, 200, "", sectionOp(1))
	r.apply(guest, 200, "", noteOp(2), op("move", 2, `,"x":3,"y":5`+parent(1)))
	deleted := r.apply(fac, 200, "", op("delete", 1, ""))
	group := fmt.Sprintf(`,"regroup":[{"sectionId":%q,"ids":[%q]}]`, boardID(1), boardID(2))
	body := guardedBody(t, 220, deleted, group, restoreOp(1, 2))
	r.send(fac, "apply", body, 200, "")
	if note := r.elements(guest)[2]; note.ParentID != boardID(1) || note.X != 3 || note.Y != 5 || note.GeoRev != 4 {
		t.Fatalf("restored child: %+v", note)
	}
	deleted = r.apply(fac, 200, "", op("delete", 1, ""))
	r.apply(guest, 200, "", op("move", 2, `,"x":11,"y":7`))
	r.send(fac, "apply", guardedBody(t, 221, deleted, group, restoreOp(1, 4)), 409, "stale")
	if rows := r.elements(guest); len(rows) != 1 || rows[2].ParentID != "" || rows[2].X != 11 {
		t.Fatalf("partial restore: %+v", rows)
	}
}

func TestBoardGuardedReusedID(t *testing.T) {
	r, fac, guest := newBoard(t, "History continuity")
	first := r.apply(fac, 200, "", noteOp(1))
	undone := guardedBody(t, 311, first, "", op("delete", 1, ""))
	r.apply(guest, 200, "", op("move", 1, `,"x":6,"y":4`))
	r.send(fac, "apply", undone, 409, "stale")
	r.apply(fac, 200, "", op("delete", 1, ""))
	r.exec(`with dropped as (delete from board_elements where session_id=$1 returning changed_version)
 update boards set evicted_through=(select changed_version from dropped) where session_id=$1`)
	r.apply(guest, 200, "", noteOp(1))
	r.send(fac, "apply", undone, 409, "stale")
	if len(r.elements(fac)) != 1 {
		t.Fatal("undo removed the replacement")
	}
}

func TestBoardGuardedLargeSection(t *testing.T) {
	r, fac, _ := newBoard(t, "Full section")
	r.apply(fac, 200, "", sectionOp(1))
	r.exec(`insert into board_elements (session_id,id,type,parent_id,x,y,w,h,z,props,changed_version)
 select $1,gen_random_uuid(),'note',$2,n,n,100,80,'a','{"color":"blue"}',1 from generate_series(1,149) n`, boardID(1))
	_, st := r.read(fac)
	var children []string
	for _, e := range st.Elements {
		if e.ParentID != "" {
			children = append(children, fmt.Sprintf("%q", e.ID))
		}
	}
	deleted := r.apply(fac, 200, "", op("delete", 1, ""))
	group := fmt.Sprintf(`,"regroup":[{"sectionId":%q,"ids":[%s]}]`, boardID(1), strings.Join(children, ","))
	r.send(fac, "apply", guardedBody(t, 333, deleted, group, restoreOp(1, 2)), 200, "")
	if n := r.count("select count(*) from board_elements where session_id=$1 and parent_id=$2 and deleted_at is null", boardID(1)); n != 149 {
		t.Fatalf("restored %v children", n)
	}
}

func TestBoardGuardedRestoreAfterEviction(t *testing.T) {
	r, fac, guest := newBoard(t, "Replaced deletion")
	r.apply(fac, 200, "", noteOp(1))
	deleted := r.apply(fac, 200, "", op("delete", 1, ""))
	later := r.apply(fac, 200, "", noteOp(2))
	deleted["version"] = later["version"]
	body := guardedBody(t, 550, deleted, "", restoreOp(1, 2))
	r.exec(`with dropped as (delete from board_elements where session_id=$1 and deleted_at is not null returning changed_version)
 update boards set evicted_through=(select changed_version from dropped) where session_id=$1`)
	r.apply(guest, 200, "", noteOp(1))
	r.apply(guest, 200, "", op("delete", 1, ""))
	r.send(fac, "apply", body, 409, "stale")
}

func TestBoardGuardedRegroupRequiresPriorDeletion(t *testing.T) {
	r, fac, _ := newBoard(t, "Live section")
	first := r.apply(fac, 200, "", sectionOp(1), noteOp(2))
	group := fmt.Sprintf(`,"regroup":[{"sectionId":%q,"ids":[%q]}]`, boardID(1), boardID(2))
	body := guardedBody(t, 551, first, group, op("delete", 1, ""), restoreOp(1, 2))
	r.send(fac, "apply", body, 409, "stale")
}
