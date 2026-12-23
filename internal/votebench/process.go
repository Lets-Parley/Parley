package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// Keep the container identical to the Postgres image in CI.
const postgresImage = "ghcr.io/lets-parley/mirror/postgres:16-alpine@sha256:cf78e76683b9ca8c5733cbbdce6c9262b45b6767934dd0a95e671f9a0fc20685"

const benchDB = "parley_vote_bench"

var client = &http.Client{Timeout: 10 * time.Second}

func loopbackPort() (string, error) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	_, port, err := net.SplitHostPort(listener.Addr().String())
	return port, errors.Join(err, listener.Close())
}

func command(ctx context.Context, bin string, args ...string) (string, error) {
	out, err := exec.CommandContext(ctx, bin, args...).CombinedOutput()
	if err != nil {
		return "", fmt.Errorf("%s %s: %w\n%s", filepath.Base(bin), args[0], err, out)
	}
	return strings.TrimSpace(string(out)), nil
}

func temporaryPostgres(ctx context.Context, dir, pgBin string) (dsn string, stop func() error, err error) {
	port, err := loopbackPort()
	if err != nil {
		return "", nil, err
	}
	logCtx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if pgBin == "" {
		container, err := command(logCtx, "docker", "run", "--rm", "-d", "-p", "127.0.0.1:"+port+":5432",
			"-e", "POSTGRES_USER=parley", "-e", "POSTGRES_DB="+benchDB, "-e", "POSTGRES_HOST_AUTH_METHOD=trust",
			postgresImage, "-c", "shared_preload_libraries=pg_stat_statements")
		if err != nil {
			return "", nil, err
		}
		// A pull prints progress before the id on the same combined output.
		container = container[strings.LastIndexByte(container, '\n')+1:]
		stop = func() error {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			// Only cleanup: a finished run keeps its results.
			if _, err := command(ctx, "docker", "stop", container); err != nil {
				fmt.Fprintf(os.Stderr, "container %s was not stopped: %v\n", container, err)
			}
			return nil
		}
	} else {
		data := filepath.Join(dir, "db")
		pg := func(name string) string { return filepath.Join(pgBin, name) }
		if _, err := command(logCtx, pg("initdb"), "-D", data, "-A", "trust", "-U", "parley", "--no-locale", "-E", "UTF8"); err != nil {
			return "", nil, err
		}
		if _, err := command(logCtx, pg("pg_ctl"), "start", "-w", "-D", data, "-l", filepath.Join(dir, "postgres.log"),
			"-o", "-h 127.0.0.1 -p "+port+" -c unix_socket_directories='' -c shared_preload_libraries=pg_stat_statements"); err != nil {
			return "", nil, err
		}
		stop = func() error {
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()
			_, err := command(ctx, pg("pg_ctl"), "stop", "-w", "-m", "fast", "-D", data)
			return err
		}
		admin := "postgres://parley@127.0.0.1:" + port + "/postgres?sslmode=disable"
		if _, err := command(logCtx, pg("createdb"), "--maintenance-db="+admin, benchDB); err != nil {
			return "", nil, errors.Join(err, stop())
		}
	}
	return "postgres://parley@127.0.0.1:" + port + "/" + benchDB + "?sslmode=disable", stop, nil
}

func postgresReady(ctx context.Context, dsn string) (db *pgx.Conn, err error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	for {
		db, err = pgx.Connect(ctx, dsn)
		if err == nil {
			return db, nil
		}
		select {
		case <-ctx.Done():
			return nil, fmt.Errorf("waiting for disposable postgres: %w", err)
		case <-time.After(100 * time.Millisecond):
		}
	}
}

type replica struct {
	url  string
	log  string
	cmd  *exec.Cmd
	done chan error
}

func startReplica(ctx context.Context, dir, binary, dsn, label string) (*replica, error) {
	port, err := loopbackPort()
	if err != nil {
		return nil, err
	}
	r := &replica{
		url:  "http://127.0.0.1:" + port,
		log:  filepath.Join(dir, label+".log"),
		cmd:  exec.Command(binary),
		done: make(chan error, 1),
	}
	log, err := os.Create(r.log)
	if err != nil {
		return nil, err
	}
	defer log.Close()
	r.cmd.Stdout = log
	r.cmd.Stderr = log
	r.cmd.Env = []string{
		"BIND_ADDR=127.0.0.1", "PORT=" + port, "BASE_URL=" + r.url,
		"DATABASE_URL=" + dsn + "&application_name=" + label,
		"DATABASE_ALLOW_PLAINTEXT=true", "AUTH_MODE=open",
		"IDENTITY_IP_HOURLY_LIMIT=200", "METRICS_ENABLED=true",
		"GOMAXPROCS=4", "TZ=UTC",
	}
	if err := r.cmd.Start(); err != nil {
		return nil, err
	}
	go func() { r.done <- r.cmd.Wait() }()
	ready, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	for {
		req, err := http.NewRequestWithContext(ready, http.MethodGet, r.url+"/readyz", nil)
		if err != nil {
			return nil, errors.Join(err, r.stop())
		}
		if resp, err := client.Do(req); err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				return r, nil
			}
		}
		select {
		case err := <-r.done:
			return nil, fmt.Errorf("replica %s exited during startup: %v", label, err)
		case <-ready.Done():
			return nil, errors.Join(fmt.Errorf("replica %s never ready: %w", label, ready.Err()), r.stop())
		case <-time.After(50 * time.Millisecond):
		}
	}
}

func (r *replica) stop() error {
	if err := r.cmd.Process.Signal(os.Interrupt); err != nil && !errors.Is(err, os.ErrProcessDone) {
		return err
	}
	select {
	case err := <-r.done:
		return err
	case <-time.After(10 * time.Second):
		if err := r.cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
			return err
		}
		<-r.done
		return fmt.Errorf("replica did not shut down gracefully")
	}
}
