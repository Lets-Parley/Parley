package main

import (
	"errors"
	"fmt"
	"os"
	"strconv"
	"strings"
)

type machineProfile struct {
	CPUModel          string `json:"cpu_model"`
	KernelRelease     string `json:"kernel_release"`
	AddressSpaceLimit string `json:"address_space_limit"`
}

func readMachineProfile() (machineProfile, error) {
	var machine machineProfile
	cpu, err := os.ReadFile("/proc/cpuinfo")
	if err != nil {
		return machine, fmt.Errorf("reading Linux CPU metadata: %w", err)
	}
	for _, line := range strings.Split(string(cpu), "\n") {
		key, value, _ := strings.Cut(line, ":")
		switch strings.TrimSpace(key) {
		case "model name", "CPU part":
			machine.CPUModel = strings.TrimSpace(value)
		}
		if machine.CPUModel != "" {
			break
		}
	}
	release, err := os.ReadFile("/proc/sys/kernel/osrelease")
	if err != nil {
		return machine, fmt.Errorf("reading Linux kernel release: %w", err)
	}
	machine.KernelRelease = strings.TrimSpace(string(release))
	limits, err := os.ReadFile("/proc/self/limits")
	if err != nil {
		return machine, fmt.Errorf("reading Linux process limits: %w", err)
	}
	for _, line := range strings.Split(string(limits), "\n") {
		if rest, ok := strings.CutPrefix(line, "Max address space"); ok {
			if fields := strings.Fields(rest); len(fields) > 0 {
				machine.AddressSpaceLimit = fields[0]
			}
			break
		}
	}
	return machine, machine.validate()
}

func (m machineProfile) validate() error {
	if strings.TrimSpace(m.CPUModel) == "" || strings.TrimSpace(m.KernelRelease) == "" {
		return errors.New("missing CPU model or kernel release")
	}
	if m.AddressSpaceLimit == "unlimited" {
		return nil
	}
	limit, err := strconv.ParseUint(m.AddressSpaceLimit, 10, 64)
	if err != nil || limit == 0 {
		return errors.New("missing or invalid address-space limit")
	}
	return nil
}
