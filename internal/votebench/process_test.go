package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestFailedContainerStopDoesNotFailTheRun(t *testing.T) {
	bin := t.TempDir()
	calls := filepath.Join(bin, "calls")
	docker := "#!/bin/sh\necho \"$1\" >>'" + calls + "'\n[ \"$1\" = run ] && echo container-id && exit 0\necho 'page not found' >&2\nexit 1\n"
	if err := os.WriteFile(filepath.Join(bin, "docker"), []byte(docker), 0o700); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin)
	_, stop, err := temporaryPostgres(t.Context(), t.TempDir(), "")
	if err != nil {
		t.Fatal(err)
	}
	if err := stop(); err != nil {
		t.Fatalf("stop returned %v, want the failure logged only", err)
	}
	got, err := os.ReadFile(calls)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != "run\nstop\n" {
		t.Fatalf("docker calls = %q, want run then stop", got)
	}
}
