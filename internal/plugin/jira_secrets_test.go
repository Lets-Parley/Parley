package plugin

import (
	"context"
	"errors"
	"strings"
	"testing"
)

// A sealed table missing from the boot count or the reseal lock would leave
// its rows stale or racing the binding marker without any test noticing.
func TestEverySealedTableIsCountedAndLocked(t *testing.T) {
	for _, st := range sealedTables {
		_, table, _ := strings.Cut(st.sel, " from ")
		table = strings.Fields(table)[0]
		if !strings.Contains(staleSecretsSQL, "from "+table+" ") {
			t.Errorf("StaleSecrets does not count %s", table)
		}
		if !strings.Contains(resealLockSQL, " "+table+",") && !strings.Contains(resealLockSQL, " "+table+" ") {
			t.Errorf("ResealSecrets does not lock %s", table)
		}
	}
	found := false
	for _, st := range sealedTables {
		found = found || strings.Contains(st.sel, "from jira_user_connections")
	}
	if !found {
		t.Error("jira_user_connections is not in sealedTables")
	}
}

// A Jira refresh token sealed under the old key survives an interrupted
// rotation (reseal not yet run), is counted stale, and the reseal moves it to
// the current key. A corrupt row and a row under an unknown key never open.
func TestJiraConnectionSecretRotation(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	clearSecrets(t, pool)
	var userID, orgID string
	if err := pool.QueryRow(ctx, "insert into users (name) values ('Ada') returning id::text").Scan(&userID); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, "select id::text from orgs where slug = 'default'").Scan(&orgID); err != nil {
		t.Fatal(err)
	}
	old := &Store{Pool: pool, Cipher: mustCipher(t, oldSecretKey, "")}
	id := "00000000-0000-4000-8000-000000000001"
	aad := JiraConnectionSecretAAD(id, orgID+"|"+userID)
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	nonce, sealed, key, err := old.SealBoundInTx(ctx, tx, aad, "refresh")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `insert into jira_user_connections (id, org_id, user_id, nonce, ciphertext, key_id) values ($1,$2,$3,$4,$5,$6)`, id, orgID, userID, nonce, sealed, key); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	rotated := &Store{Pool: pool, Cipher: mustCipher(t, newSecretKey, oldSecretKey)}
	if got, err := rotated.Cipher.OpenBound(key, aad, nonce, sealed); err != nil || got != "refresh" {
		t.Fatalf("interrupted rotation: %q %v", got, err)
	}
	if n, err := rotated.StaleSecrets(ctx); err != nil || n != 1 {
		t.Fatalf("stale = %d %v, want 1", n, err)
	}
	if _, remaining, err := rotated.ResealSecrets(ctx); err != nil || remaining != 0 {
		t.Fatalf("reseal: remaining %d %v", remaining, err)
	}
	t.Cleanup(func() { _, _ = pool.Exec(context.Background(), "delete from secret_binding") })
	if err := pool.QueryRow(ctx, "select nonce, ciphertext, key_id from jira_user_connections where id = $1", id).Scan(&nonce, &sealed, &key); err != nil {
		t.Fatal(err)
	}
	if key != rotated.Cipher.KeyID() {
		t.Fatal("reseal did not move the row to the current key")
	}
	if _, err := mustCipher(t, newSecretKey, "").OpenBound(key, aad, nonce, sealed); err != nil {
		t.Fatalf("resealed row does not open under the new key alone: %v", err)
	}
	if _, err := mustCipher(t, oldSecretKey, "").OpenBound(key, aad, nonce, sealed); !errors.Is(err, ErrSecretUndecryptable) {
		t.Fatal("the wrong key opened the row")
	}
	corrupt := append([]byte{}, sealed...)
	corrupt[0] ^= 0xff
	if _, err := rotated.Cipher.OpenBound(key, aad, nonce, corrupt); !errors.Is(err, ErrSecretUndecryptable) {
		t.Fatal("corrupt ciphertext opened")
	}
	if _, err := rotated.Cipher.OpenBound(key, PublicationSecretAAD(id, orgID+"|"+userID), nonce, sealed); !errors.Is(err, ErrSecretUndecryptable) {
		t.Fatal("a jira row opened under the publication binding")
	}
}

// SealBoundInTx waits on a reseal holding the marker, like every writer.
func TestSealBoundInTxWaitsOnTheReseal(t *testing.T) {
	pool := testPool(t)
	ctx := context.Background()
	reseal, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = reseal.Rollback(ctx) }()
	if _, err := reseal.Exec(ctx, resealLockSQL); err != nil {
		t.Fatal(err)
	}
	writer, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = writer.Rollback(ctx) }()
	if _, err := writer.Exec(ctx, "set local lock_timeout = '200ms'"); err != nil {
		t.Fatal(err)
	}
	s := &Store{Pool: pool, Cipher: mustCipher(t, oldSecretKey, "")}
	if _, _, _, err := s.SealBoundInTx(ctx, writer, []byte("x"), "p"); err == nil {
		t.Fatal("sealed while a reseal held the binding marker")
	}
}
