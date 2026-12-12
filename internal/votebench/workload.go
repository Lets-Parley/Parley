package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gorilla/websocket"
	"github.com/jackc/pgx/v5"
)

const members = 12

type member struct {
	ID     string
	cookie *http.Cookie
}

type envelope struct {
	SpaceSlug string
	OrgSlug   string
	ID        string
	Kind      string
	Revealed  bool
	Version   int64
	Presence  []string
	State     struct {
		CurrentStoryID string
		RoundVersion   int64
		AutoReveal     bool
		Stories        []struct {
			ID           string
			Title        string
			Notes        string
			VotedUserIDs []string
			Votes        json.RawMessage
			Results      json.RawMessage
		}
	}
}

func request(ctx context.Context, origin, method, path string, cookie *http.Cookie, body, response any, status int) (*http.Response, error) {
	var data []byte
	if body != nil {
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return nil, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, origin+path, bytes.NewReader(data))
	if err != nil {
		return nil, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != status {
		msg, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return nil, fmt.Errorf("%s %s: HTTP %d, want %d: %s", method, path, resp.StatusCode, status, msg)
	}
	if response != nil {
		return resp, json.NewDecoder(resp.Body).Decode(response)
	}
	_, err = io.Copy(io.Discard, resp.Body)
	return resp, err
}

type socketFrame struct {
	env     envelope
	decoded time.Time
	size    int
	err     error
}

type socket struct {
	frames  <-chan socketFrame
	last    int64
	skipped int64
	conn    *websocket.Conn
	cancel  context.CancelFunc
	stopped <-chan struct{}
}

func connect(ctx context.Context, origin, id string, who member) (*socket, error) {
	dialer := websocket.Dialer{HandshakeTimeout: 10 * time.Second}
	ws, resp, err := dialer.DialContext(ctx, "ws"+strings.TrimPrefix(origin, "http")+"/ws?session="+id, http.Header{
		"Cookie": {who.cookie.Name + "=" + who.cookie.Value},
		"Origin": {origin},
	})
	if err != nil {
		if resp != nil {
			resp.Body.Close()
		}
		return nil, fmt.Errorf("connecting to room: %w", err)
	}
	ctx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	frames := make(chan socketFrame, 64)
	go func() {
		defer close(done)
		defer close(frames)
		for {
			kind, msg, err := ws.ReadMessage()
			f := socketFrame{size: len(msg), err: err}
			if err == nil {
				if kind == websocket.TextMessage {
					f.err = json.Unmarshal(msg, &f.env)
					f.decoded = time.Now()
				} else {
					f.err = fmt.Errorf("unexpected websocket message type %d", kind)
				}
			}
			select {
			case frames <- f:
			case <-ctx.Done():
				return
			}
			if f.err != nil {
				return
			}
		}
	}()
	return &socket{frames: frames, conn: ws, cancel: cancel, stopped: done}, nil
}

func (s *socket) close() {
	s.cancel()
	s.conn.Close()
	<-s.stopped
}

func hiddenPoker(env envelope) error {
	if env.Revealed || env.State.AutoReveal {
		return errors.New("room revealed during hidden voting")
	}
	for _, story := range env.State.Stories {
		if len(story.Votes) != 0 || len(story.Results) != 0 {
			return errors.New("hidden frame contained votes or results")
		}
		if story.ID != env.State.CurrentStoryID && len(story.VotedUserIDs) != 0 {
			return errors.New("hidden vote appeared on a different story")
		}
	}
	return nil
}

func (s *socket) await(ctx context.Context, id string, want int64, present int) (socketFrame, error) {
	for {
		select {
		case <-ctx.Done():
			return socketFrame{}, fmt.Errorf("client failed to reach version %d from %d: %w", want, s.last, ctx.Err())
		case f, ok := <-s.frames:
			if !ok {
				return f, errors.New("socket closed")
			}
			if f.err != nil {
				return f, f.err
			}
			if f.env.ID != id || f.env.Version < s.last || f.env.Version > want {
				return f, fmt.Errorf("unexpected frame from room %q at version %d (last %d, want %d)", f.env.ID, f.env.Version, s.last, want)
			}
			if s.last > 0 && f.env.Version > s.last+1 {
				s.skipped += f.env.Version - s.last - 1
			}
			s.last = f.env.Version
			if f.env.Kind == "poker" {
				if err := hiddenPoker(f.env); err != nil {
					return f, err
				}
			}
			if f.env.Version == want && len(f.env.Presence) >= present {
				return f, nil
			}
		}
	}
}

type room struct {
	origin  string
	space   string
	id      string
	story   string
	round   int64
	version int64
	cases   workload
	people  []member
	readers []*socket
}

func createRoom(ctx context.Context, origin, space, kind string, owner member) (string, error) {
	var out struct{ ID string }
	_, err := request(ctx, origin, http.MethodPost, space+"/sessions", owner.cookie, map[string]any{
		"kind": kind, "title": "Delivery fixture " + kind, "config": map[string]any{},
	}, &out, http.StatusCreated)
	return out.ID, err
}

func makeRoom(ctx context.Context, db *pgx.Conn, origin string, c workload, i int) (room, error) {
	r := room{origin: origin, cases: c}
	for n := range members {
		var who member
		resp, err := request(ctx, origin, http.MethodPost, "/api/me", nil,
			map[string]string{"name": fmt.Sprintf("Member %02d", n+1)}, &who, http.StatusCreated)
		if err != nil {
			return r, err
		}
		for _, cookie := range resp.Cookies() {
			if cookie.Name == "parley_session" {
				who.cookie = cookie
			}
		}
		if who.ID == "" || who.cookie == nil {
			return r, errors.New("identity response omitted id or cookie")
		}
		r.people = append(r.people, who)
	}
	owner := r.people[0]
	var space struct{ Slug, Passcode string }
	if _, err := request(ctx, origin, http.MethodPost, "/api/spaces", owner.cookie,
		map[string]string{"name": fmt.Sprintf("Delivery fixture %d", i+1)}, &space, http.StatusCreated); err != nil {
		return r, err
	}
	r.space = "/api/orgs/default/spaces/" + space.Slug
	for _, who := range r.people[1:] {
		if _, err := request(ctx, origin, http.MethodPost, r.space+"/join", who.cookie,
			map[string]string{"passcode": space.Passcode}, nil, http.StatusNoContent); err != nil {
			return r, err
		}
	}
	var err error
	r.id, err = createRoom(ctx, origin, r.space, "poker", owner)
	if err != nil {
		return r, err
	}
	if err := db.QueryRow(ctx, `
		with seeded as (
			insert into stories (session_id, title, notes, position)
			select $1, 'Story ' || n, repeat('x', $3::int), n from generate_series(1, $2::int) n
			returning id, position
		)
		select id::text from seeded where position = 1`, r.id, c.Stories, c.NoteChars).Scan(&r.story); err != nil {
		return r, fmt.Errorf("seeding synthetic stories: %w", err)
	}
	if _, err := request(ctx, origin, http.MethodPost, r.path()+"/actions/select", owner.cookie,
		map[string]any{"storyId": r.story, "expectedRoundVersion": 0, "expectedCurrentStoryId": ""}, nil, http.StatusNoContent); err != nil {
		return r, err
	}
	initial, err := r.snapshot(ctx)
	if err != nil {
		return r, err
	}
	r.round, r.version = initial.State.RoundVersion, initial.Version
	return r, r.check(initial, nil)
}

func (r room) path() string { return "/api/sessions/" + r.id }

func (r room) snapshot(ctx context.Context) (envelope, error) {
	var env envelope
	_, err := request(ctx, r.origin, http.MethodGet, r.path(), r.people[0].cookie, nil, &env, http.StatusOK)
	return env, err
}

func (r room) check(env envelope, voted []string) error {
	if err := hiddenPoker(env); err != nil {
		return err
	}
	if env.ID != r.id || env.Kind != "poker" || env.Version != r.version ||
		env.State.RoundVersion != r.round || env.State.CurrentStoryID != r.story || len(env.State.Stories) != r.cases.Stories {
		return fmt.Errorf("unexpected poker snapshot at version %d: version, round, selection or backlog changed", env.Version)
	}
	for i, story := range env.State.Stories {
		if story.Title != fmt.Sprintf("Story %d", i+1) || len(story.Notes) != r.cases.NoteChars {
			return fmt.Errorf("fixture story %d changed", i+1)
		}
		if i == 0 {
			actual, expected := slices.Clone(story.VotedUserIDs), slices.Clone(voted)
			slices.Sort(actual)
			slices.Sort(expected)
			if story.ID != r.story || !slices.Equal(actual, expected) {
				return fmt.Errorf("participation does not match committed votes at version %d", env.Version)
			}
		}
	}
	return nil
}

func (r room) collect(ctx context.Context, start time.Time, voted []string) (sample, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	result := sample{Version: r.version}
	for i, sub := range r.readers {
		f, err := sub.await(ctx, r.id, r.version, members)
		if err == nil {
			if !start.IsZero() && f.decoded.Before(start) {
				err = errors.New("version already arrived before its vote")
			} else {
				err = r.check(f.env, voted)
			}
		}
		if err != nil {
			return result, fmt.Errorf("client %d: %w", i+1, err)
		}
		result.Bytes = append(result.Bytes, f.size)
		if !start.IsZero() {
			result.AllDecodedMS = max(result.AllDecodedMS, millis(f.decoded.Sub(start)))
		}
	}
	return result, nil
}

func (r room) vote(ctx context.Context, n int, value string) error {
	_, err := request(ctx, r.origin, http.MethodPost, r.path()+"/actions/vote", r.people[n].cookie, map[string]any{
		"storyId": r.story, "value": value, "expectedRoundVersion": r.round,
	}, nil, http.StatusNoContent)
	return err
}

// The standup socket is only a notification fence. Standup does not execute
// the grouped poker SELECT, and the two fences run outside the timed interval.
func (r room) fence(ctx context.Context, sub *socket, id, method, suffix string, version int64) error {
	path := "/api/sessions/" + id + suffix
	if _, err := request(ctx, r.origin, method, path, r.people[0].cookie, nil, nil, http.StatusNoContent); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, err := sub.await(ctx, id, version, 1)
	return err
}
