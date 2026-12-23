package main

import "testing"

// PARLEY_MAX_ORGS_PER_USER reaches api.Options; unset leaves the api default
// (zero), and a value that is not a positive integer stops the boot.
func TestMaxOrgsPerUserReachesTheAPI(t *testing.T) {
	for raw, want := range map[string]int{"": 0, "7": 7} {
		baseConfigEnv(t)
		t.Setenv("PARLEY_MAX_ORGS_PER_USER", raw)
		cfg, err := loadConfig()
		if err != nil {
			t.Fatalf("%q: %v", raw, err)
		}
		if got := apiOptions(t.Context(), cfg, true, nil, nil, nil).MaxOrgsPerUser; got != want {
			t.Errorf("%q: Options.MaxOrgsPerUser = %d, want %d", raw, got, want)
		}
	}
	for _, raw := range []string{"0", "-1", "three"} {
		baseConfigEnv(t)
		t.Setenv("PARLEY_MAX_ORGS_PER_USER", raw)
		if _, err := loadConfig(); err == nil {
			t.Errorf("%q was accepted", raw)
		}
	}
}
