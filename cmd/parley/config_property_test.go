package main

import (
	"strconv"
	"strings"
	"testing"
)

func FuzzConfigMetricsSetting(f *testing.F) {
	f.Add("", false, false)
	f.Add("", true, false)
	f.Add("true", false, false)
	f.Add(" 1 ", true, false)
	f.Add("yes", true, false)
	f.Add("yes", true, true)
	f.Add("0", false, false)
	f.Fuzz(func(t *testing.T, value string, fromFile, override bool) {
		// Exercise one setting at a time without fuzz-controlled keys or paths.
		if len(value) > 256 || strings.ContainsAny(value, "\x00\r\n\"'") {
			t.Skip()
		}
		baseConfigEnv(t)
		t.Setenv("PARLEY_CONFIG_FILE", "")
		t.Setenv("METRICS_ENABLED", value)
		effective := value
		if fromFile {
			t.Setenv("METRICS_ENABLED", "")
			t.Setenv("PARLEY_CONFIG_FILE", writeConfig(t, "METRICS_ENABLED="+value+"\n"))
			effective = strings.TrimSpace(value)
		}
		if override {
			t.Setenv("METRICS_ENABLED", "false")
			effective = "false"
		}

		cfg, err := loadConfig()
		if effective == "" {
			effective = "false"
		}
		want, parseErr := strconv.ParseBool(effective)
		if parseErr != nil {
			if err == nil || !strings.HasPrefix(err.Error(), "METRICS_ENABLED ") || !strings.HasSuffix(err.Error(), " is not a boolean — use true or false") {
				t.Fatalf("invalid metrics %q returned %v", effective, err)
			}
			_, again := loadConfig()
			if again == nil || again.Error() != err.Error() {
				t.Fatalf("metrics validation changed from %v to %v", err, again)
			}
			return
		}
		if err != nil || cfg.MetricsEnabled != want {
			t.Fatalf("metrics %q: enabled=%t, error=%v, want %t", effective, cfg.MetricsEnabled, err, want)
		}
	})
}
