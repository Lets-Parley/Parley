package main

import (
	"context"
	"errors"
	"flag"
	"net"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"
)

func TestCheckConfigSuppressesUnrecognizedDiagnostics(t *testing.T) {
	for _, message := range []string{"postgres://user:password@host", "SECRET_MARKER is invalid", "DATABASE_URL=secret"} {
		if strings.Contains(checkConfigSetting(errors.New(message)), strings.Fields(message)[0]) {
			t.Errorf("disclosed unknown diagnostic %q", message)
		}
	}
}

func TestCheckConfig(t *testing.T) {
	if len(os.Args) > 2 && os.Args[2] == "--" {
		os.Args = append([]string{"parley"}, os.Args[3:]...)
		flag.CommandLine = flag.NewFlagSet("parley", flag.ExitOnError)
		main()
		return
	}

	// A bound port makes both an attempted dial and an attempted bind observable.
	trap, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer trap.Close()
	addr := trap.Addr().String()
	_, port, err := net.SplitHostPort(addr)
	if err != nil {
		t.Fatal(err)
	}
	file := writeConfig(t, "DATABASE_URL=postgres://user:secret-marker@"+addr+"/app?sslmode=require\n"+
		"BIND_ADDR=127.0.0.1\nPORT="+port+"\nLOG_LEVEL=invalid-marker\n"+
		"AUTH_MODE=oidc\nOIDC_CLIENT_ID=example\nOIDC_CLIENT_SECRET=secret-marker\nOIDC_ISSUER=http://"+addr+"\n")
	for _, tc := range []struct {
		name string
		args []string
		env  []string
		code int
		want string
	}{
		{"file and override", nil, []string{"LOG_LEVEL=info"}, 0, "connectivity"},
		{"file value", nil, nil, 1, "LOG_LEVEL"},
		{"startup rejects same value", []string{}, nil, 1, "LOG_LEVEL"},
		{"invalid pool option", nil, []string{"DATABASE_URL=postgres://user:secret-marker@localhost/db?sslmode=require&pool_max_conns=invalid-marker", "LOG_LEVEL=info"}, 1, "DATABASE_URL"},
		{"missing database", nil, []string{"PARLEY_CONFIG_FILE="}, 1, "DATABASE_URL"},
		{"invalid plugin key", nil, []string{"LOG_LEVEL=info", "PLUGIN_SECRET_KEY=secret-marker"}, 1, "PLUGIN_SECRET_KEY"},
		{"missing current key", nil, []string{"LOG_LEVEL=info", "PLUGIN_SECRET_KEY_PREVIOUS=secret-marker"}, 1, "PLUGIN_SECRET_KEY_PREVIOUS"},
		{"invalid issuer", nil, []string{"LOG_LEVEL=info", "OIDC_ISSUER=bad%?token=secret-marker"}, 1, "OIDC_ISSUER"},
		{"malformed file", nil, []string{"PARLEY_CONFIG_FILE=" + writeConfig(t, "OIDC_CLIENT_SECRET: secret-marker")}, 1, "PARLEY_CONFIG_FILE"},
		{"missing Jira secret", nil, []string{"LOG_LEVEL=info", "JIRA_OAUTH_CLIENT_ID=secret-marker"}, 1, "JIRA_OAUTH_CLIENT_SECRET"},
		{"missing project", nil, []string{"EMBED_PROVIDERS=meet"}, 1, "MEET_CLOUD_PROJECT_NUMBER"},
		{"insecure origin", nil, []string{"EMBED_PROVIDERS=meet", "MEET_CLOUD_PROJECT_NUMBER=123"}, 1, "BASE_URL"},
		{"reseal first", []string{"secrets", "reseal", "-check-config"}, []string{"LOG_LEVEL=info"}, 1, "check-config"},
		{"reseal double dash", []string{"secrets", "reseal", "--check-config=true"}, []string{"LOG_LEVEL=info"}, 1, "check-config"},
		{"reseal last", []string{"-check-config", "secrets", "reseal"}, []string{"LOG_LEVEL=info"}, 1, "check-config"},
		{"mixed flags", []string{"-healthcheck", "-check-config"}, nil, 1, "check-config"},
		{"version ignores config", []string{"-version"}, nil, 0, version},
	} {
		t.Run(tc.name, func(t *testing.T) {
			args := tc.args
			if args == nil {
				args = []string{"-check-config"}
			}
			ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
			defer cancel()
			cmd := exec.CommandContext(ctx, os.Args[0], append([]string{"-test.run=^TestCheckConfig$", "--"}, args...)...)
			cmd.Env = append([]string{"PARLEY_CONFIG_FILE=" + file, "GOMAXPROCS=2"}, tc.env...)
			out, err := cmd.CombinedOutput()
			if cmd.ProcessState == nil || cmd.ProcessState.ExitCode() != tc.code || !strings.Contains(string(out), tc.want) {
				t.Fatalf("want exit %d and %q, got %v: %s", tc.code, tc.want, err, out)
			}
			if len(args) > 0 && (strings.Contains(string(out), "marker") || strings.Contains(string(out), "postgres://")) {
				t.Errorf("configuration leaked: %s", out)
			}
		})
	}
	if err := trap.(*net.TCPListener).SetDeadline(time.Now().Add(50 * time.Millisecond)); err != nil {
		t.Fatal(err)
	}
	if conn, err := trap.Accept(); err == nil {
		conn.Close()
		t.Fatal("CLI contacted Postgres, OIDC or the health endpoint")
	} else if !os.IsTimeout(err) {
		t.Fatal(err)
	}
}
