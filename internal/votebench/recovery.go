package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

type recoveryResult struct {
	ParleySHA256     string  `json:"parley_sha256"`
	PostgresVersion  string  `json:"postgres_version"`
	Stories          int     `json:"stories"`
	Replicas         int     `json:"replicas"`
	WebSocketViewers int     `json:"websocket_viewers"`
	Error            string  `json:"error,omitempty"`
	RestartMS        float64 `json:"restart_to_current_ms"`
	DumpMS           float64 `json:"dump_ms"`
	RecoveryMS       float64 `json:"clean_cluster_restore_to_verified_ms"`
	Final            int64   `json:"final_version"`
	ExportSize       int     `json:"verified_csv_bytes"`
	Match            bool    `json:"restored_data_matches"`
}

func redeemGuest(ctx context.Context, r room) (member, error) {
	var link struct{ Token string }
	if _, err := request(ctx, r.origin, http.MethodPost, r.path()+"/links", r.people[0].cookie,
		map[string]string{}, &link, http.StatusCreated); err != nil {
		return member{}, err
	}
	var grant struct{ Me struct{ ID string } }
	resp, err := request(ctx, r.origin, http.MethodPost, "/api/links/redeem", nil,
		map[string]string{"token": link.Token, "name": "Fixture Guest"}, &grant, http.StatusCreated)
	if err != nil {
		return member{}, err
	}
	for _, c := range resp.Cookies() {
		if c.Name == "parley_session" && grant.Me.ID != "" {
			return member{ID: grant.Me.ID, cookie: c}, nil
		}
	}
	return member{}, errors.New("guest redemption omitted identity or cookie")
}

func recoveryFrame(ctx context.Context, r room, ws *socket, guest, revealed bool, voters int) error {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	for {
		select {
		case <-ctx.Done():
			return fmt.Errorf("recovery socket did not reach version %d: %w", r.version, ctx.Err())
		case f, ok := <-ws.frames:
			if !ok {
				return errors.New("recovery socket closed")
			}
			if f.err != nil {
				return f.err
			}
			env := f.env
			if env.Version < r.version || (voters == 0 && len(env.Presence) < 3) {
				continue
			}
			return checkRecoveryFrame(r, env, guest, revealed, voters)
		}
	}
}

func checkRecoveryFrame(r room, env envelope, guest, revealed bool, voters int) error {
	if env.ID != r.id || env.Version != r.version || env.State.RoundVersion != r.round ||
		env.State.CurrentStoryID != r.story || len(env.State.Stories) != r.cases.Stories || env.Revealed != revealed {
		return fmt.Errorf("unexpected recovery snapshot at version %d", env.Version)
	}
	if guest && (env.SpaceSlug != "" || env.OrgSlug != "") {
		return errors.New("guest received space or organization data")
	}
	story := env.State.Stories[0]
	if story.ID != r.story || len(story.VotedUserIDs) != voters {
		return errors.New("voter count or selected story changed")
	}
	if !revealed {
		return hiddenPoker(env)
	}
	if len(story.Votes) == 0 || len(story.Results) == 0 {
		return errors.New("revealed vote results missing")
	}
	return nil
}

func recoveryExport(ctx context.Context, r room) ([]byte, error) {
	const limit = 2 << 20
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.origin+r.path()+"/export.csv", nil)
	if err != nil {
		return nil, err
	}
	req.AddCookie(r.people[0].cookie)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("member export returned %d", resp.StatusCode)
	}
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}

func runRecovery(ctx context.Context, binary, pgBin string) (out recoveryResult, err error) {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	scenario := workload{Stories: 500, NoteChars: 400, Replicas: 2}
	out.Stories, out.Replicas, out.WebSocketViewers = scenario.Stories, scenario.Replicas, 3
	defer func() {
		if err != nil {
			out.Error = err.Error()
		}
	}()
	if pgBin == "" {
		return out, errors.New("recovery requires -pg-bin with pg_dump and pg_restore")
	}
	release, err := os.Open(binary)
	if err != nil {
		return out, err
	}
	hash := sha256.New()
	_, hashErr := io.Copy(hash, release)
	if err := errors.Join(hashErr, release.Close()); err != nil {
		return out, err
	}
	out.ParleySHA256 = fmt.Sprintf("%x", hash.Sum(nil))
	dir, err := os.MkdirTemp("", "parley-release-recovery-")
	if err != nil {
		return out, err
	}
	defer func() {
		if err == nil {
			err = os.RemoveAll(dir)
		} else {
			fmt.Fprintln(os.Stderr, "disposable recovery logs:", dir)
		}
	}()
	sourceDir := filepath.Join(dir, "source")
	if err := os.Mkdir(sourceDir, 0700); err != nil {
		return out, err
	}
	source, stopSource, err := temporaryPostgres(ctx, sourceDir, pgBin)
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, stopSource()) }()
	db, err := postgresReady(ctx, source)
	if err != nil {
		return out, err
	}
	defer db.Close(context.Background())
	if err := db.QueryRow(ctx, "show server_version").Scan(&out.PostgresVersion); err != nil {
		return out, err
	}

	a, err := startReplica(ctx, dir, binary, source, "before-restart-A")
	if err != nil {
		return out, err
	}
	defer func() {
		if a != nil {
			err = errors.Join(err, a.stop())
		}
	}()
	b, err := startReplica(ctx, dir, binary, source, "B")
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, b.stop()) }()

	r, err := makeRoom(ctx, db, a.url, scenario, 0)
	if err != nil {
		return out, err
	}
	guest, err := redeemGuest(ctx, r)
	if err != nil {
		return out, err
	}
	ownerSocket, err := connect(ctx, a.url, r.id, r.people[0])
	if err != nil {
		return out, err
	}
	defer ownerSocket.close()
	peerSocket, err := connect(ctx, b.url, r.id, r.people[1])
	if err != nil {
		return out, err
	}
	defer peerSocket.close()
	guestSocket, err := connect(ctx, b.url, r.id, guest)
	if err != nil {
		return out, err
	}
	defer guestSocket.close()
	viewers := []*socket{ownerSocket, peerSocket, guestSocket}
	for i, ws := range viewers {
		if err := recoveryFrame(ctx, r, ws, i == 2, false, 0); err != nil {
			return out, err
		}
	}
	if err := r.vote(ctx, 0, "3"); err != nil {
		return out, err
	}
	r.version++
	for i, ws := range viewers {
		if err := recoveryFrame(ctx, r, ws, i == 2, false, 1); err != nil {
			return out, err
		}
	}

	restart := time.Now()
	ownerSocket.close()
	stopErr := a.stop()
	a = nil
	if stopErr != nil {
		return out, stopErr
	}
	r.origin = b.url
	if err := r.vote(ctx, 1, "5"); err != nil {
		return out, err
	}
	r.version++
	for i, ws := range viewers[1:] {
		if err := recoveryFrame(ctx, r, ws, i == 1, false, 2); err != nil {
			return out, err
		}
	}
	a, err = startReplica(ctx, dir, binary, source, "after-restart-A")
	if err != nil {
		return out, err
	}
	r.origin = a.url
	reconnected, err := connect(ctx, a.url, r.id, r.people[0])
	if err != nil {
		return out, err
	}
	defer reconnected.close()
	if err := recoveryFrame(ctx, r, reconnected, false, false, 2); err != nil {
		return out, err
	}
	out.RestartMS = millis(time.Since(restart))

	if _, err := request(ctx, r.origin, http.MethodPost, r.path()+"/actions/reveal",
		r.people[0].cookie, nil, nil, http.StatusNoContent); err != nil {
		return out, err
	}
	r.version++
	for i, ws := range []*socket{reconnected, peerSocket, guestSocket} {
		if err := recoveryFrame(ctx, r, ws, i == 2, true, 2); err != nil {
			return out, err
		}
	}
	exported, err := recoveryExport(ctx, r)
	if err != nil {
		return out, err
	}
	if !bytes.Contains(exported, []byte("Member 01: 3")) || !bytes.Contains(exported, []byte("Member 02: 5")) {
		return out, errors.New("export missed revealed votes")
	}

	if _, err := request(ctx, r.origin, http.MethodGet, r.path()+"/export.csv",
		guest.cookie, nil, nil, http.StatusForbidden); err != nil {
		return out, err
	}
	backup := filepath.Join(dir, "synthetic.dump")
	dumpStarted := time.Now()
	if _, err := command(ctx, filepath.Join(pgBin, "pg_dump"), "--format=custom", "--file="+backup, source); err != nil {
		return out, err
	}
	out.DumpMS = millis(time.Since(dumpStarted))

	started := time.Now()
	targetDir := filepath.Join(dir, "target")
	if err := os.Mkdir(targetDir, 0700); err != nil {
		return out, err
	}
	target, stopTarget, err := temporaryPostgres(ctx, targetDir, pgBin)
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, stopTarget()) }()
	if _, err := command(ctx, filepath.Join(pgBin, "pg_restore"), "--exit-on-error", "--no-owner", "--dbname="+target, backup); err != nil {
		return out, err
	}
	restored, err := startReplica(ctx, dir, binary, target, "restored")
	if err != nil {
		return out, err
	}
	defer func() { err = errors.Join(err, restored.stop()) }()
	r.origin = restored.url
	for i, who := range []member{r.people[0], r.people[1], guest} {
		var env envelope
		if _, err := request(ctx, r.origin, http.MethodGet, r.path(), who.cookie, nil, &env, http.StatusOK); err != nil {
			return out, err
		}
		if err := checkRecoveryFrame(r, env, i == 2, true, 2); err != nil {
			return out, err
		}
	}
	if _, err := request(ctx, r.origin, http.MethodGet, r.path()+"/export.csv",
		guest.cookie, nil, nil, http.StatusForbidden); err != nil {
		return out, err
	}
	csv, err := recoveryExport(ctx, r)
	if err != nil {
		return out, err
	}
	if !bytes.Equal(csv, exported) {
		return out, errors.New("restored CSV differs")
	}
	out.Final, out.ExportSize, out.Match = r.version, len(exported), true
	out.RecoveryMS = millis(time.Since(started))
	return out, nil
}
