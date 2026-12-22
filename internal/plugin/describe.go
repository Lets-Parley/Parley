package plugin

import (
	"fmt"
	"slices"
	"sort"
	"strings"
)

// Consent copy lives here, next to the guards that enforce it.
//
// The operator screen is the only place a human sees what a plugin is asking
// for before it gets it, so the wording is part of the security boundary. Two
// rules follow from that, and both are the reason this file is in the plugin
// package rather than in the web bundle:
//
//   - A grant is described by what it *permits in consequence*, not by what it
//     is called. "fetch: api.example.com" tells an operator nothing; "can send
//     anything it holds, including room data, to api.example.com" tells them
//     what they are agreeing to.
//   - An unscoped grant is never described in the singular. State.Allows treats
//     an empty scope as "any", so a grant of session:read with no scope covers
//     every session id the plugin may reach; a sentence reading "the live state
//     of a session" describes something far smaller than what is being agreed
//     to, and an understating description is a security defect rather than
//     copy. TestAnUnscopedGrantSaysSoAndAScopedOneNamesIt asserts the
//     distinction.
//   - What the session grants reach is bounded by the host and not by the
//     scope, so the copy says so. api.pluginSessions refuses any room whose
//     kind this install does not provide, which is why "every session on this
//     instance, in every space and every org" — what these two sentences used
//     to promise, accurately, before that guard existed — is now overstating
//     rather than understating. Overstating is its own defect: an operator who
//     reads a grant as broader than it is cannot tell a plugin that needs the
//     access from one that is asking for the world.
//   - A wildcard allowlist entry is expanded into worked examples produced from
//     hostAllowed itself, so the screen cannot drift away from the enforcement.
//     TestExplanationsMatchTheGuard asserts every example against hostAllowed.

// DescribedGrant is one grant as an operator reads it.
type DescribedGrant struct {
	Capability string `json:"capability"`
	Scope      string `json:"scope"`
	// Permits is the consequence sentence. Always populated; an unknown
	// capability gets the deliberately alarming fallback rather than silence.
	Permits string `json:"permits"`
	Limits  string `json:"limits,omitempty"`
	// Allows and Refuses are worked examples, presently only for fetch. They
	// are what makes a wildcard readable: a grant a human cannot read is not
	// consent.
	Allows  []string `json:"allows,omitempty"`
	Refuses []string `json:"refuses,omitempty"`
}

// Describe turns one grant into the sentence the consent screen shows.
func Describe(g Grant) DescribedGrant {
	out := DescribedGrant{Capability: g.Capability, Scope: g.Scope}
	switch g.Capability {
	case CapabilityFetch:
		e := ExplainAllowPattern(g.Scope)
		out.Permits = "Can send anything it holds — including room data it has read — to " + e.Summary + "."
		out.Allows, out.Refuses = e.Allows, e.Refuses
	case CapabilityKV:
		if g.Scope == "" {
			out.Permits = "Can store and read back data of its own on this server, under any key. It cannot see what another plugin stored."
		} else {
			out.Permits = fmt.Sprintf("Can store and read back data of its own on this server, under keys beginning %q. It cannot see what another plugin stored.", g.Scope)
		}
	case CapabilitySecrets:
		if g.Scope == "" {
			out.Permits = "Can store and read back every secret on this server — API tokens, passwords — encrypted on this server. Combined with outbound access, it can send them."
		} else {
			out.Permits = fmt.Sprintf("Can store and read back the secret %q, encrypted on this server. Combined with outbound access, it can send it.", g.Scope)
		}
	case CapabilityLog:
		out.Permits = "Can write lines into this server's log, where they sit alongside Parley's own."
	case CapabilitySessionRead:
		if g.Scope == "" {
			out.Permits = "Can read the live state of every room running a ceremony this plugin itself provides, in any space in this org: who is seated, which of them is looking at its panel, and whatever that ceremony records. It cannot read a built-in room (poker, standup or retrospective), or any other plugin's rooms."
		} else {
			out.Permits = fmt.Sprintf("Can read the live state of the %q room only, and then only if that room runs a ceremony this plugin provides: who is seated, which of them is looking at its panel, and whatever that ceremony records.", g.Scope)
		}
	case CapabilitySessionHistory:
		out.Permits = "Can identify the last completed room of the same ceremony in the same space when a new room is created, and use data it holds from that room in the new one."
		out.Limits = "Each completed room is linked to at most one successor. The host's space-member projection is withheld from signed-link guests."
	case CapabilitySessionPatch:
		if g.Scope == "" {
			out.Permits = "Can change the live state of every room running a ceremony this plugin itself provides, in any space in this org — move that room's phase, reveal or hide what it is showing everyone in it. It cannot touch a built-in room (poker, standup or retrospective), or any other plugin's rooms."
		} else {
			out.Permits = fmt.Sprintf("Can change the live state of the %q room only, and then only if that room runs a ceremony this plugin provides — move that room's phase, reveal or hide what it is showing everyone in it.", g.Scope)
		}
	case CapabilitySessionAct:
		// Coarse on purpose: there is no per-action grant, and the scope is not
		// consulted (the bridge checks the capability name alone).
		out.Permits = "Can take room actions without a click, using the authority of whoever is viewing its panel, including facilitator controls when the viewer is the facilitator, in a room running a ceremony this plugin itself provides. It cannot act in a built-in room (poker, standup or retrospective), or any other plugin's rooms."
		out.Limits = "Parley checks each action as that viewer and allows only actions they may take in that room."
	case CapabilityJobs:
		out.Permits = "Can schedule its own work to run later on this server, outside any request a person made."
	case CapabilityEmit:
		out.Permits = "Can publish events of its own, which other plugins receive as though Parley had raised them."
	case CapabilityEvents:
		if g.Scope == "" {
			out.Permits = "Receives no events. An events grant must name the event it subscribes to, and this one names none."
		} else {
			out.Permits = fmt.Sprintf("Is sent a copy of every %q event, payload included.", g.Scope)
		}
	default:
		// Unknown is not harmless. An operator must be told the host cannot
		// explain what they are about to agree to.
		out.Permits = fmt.Sprintf("Parley does not recognize the capability %q and cannot say what it permits. Do not grant it.", g.Capability)
	}
	return out
}

// DescribeAll groups room activity, credentials and outbound transfers,
// then local storage and background tasks. Scope order stays stable.
func DescribeAll(grants []Grant) []DescribedGrant {
	out := make([]DescribedGrant, 0, len(grants))
	for _, g := range grants {
		out = append(out, Describe(g))
	}
	order := []string{CapabilitySessionRead, CapabilitySessionHistory, CapabilitySessionAct, CapabilitySessionPatch,
		CapabilitySecrets, CapabilityFetch, CapabilityKV, CapabilityLog, CapabilityEvents, CapabilityEmit, CapabilityJobs}
	sort.SliceStable(out, func(i, j int) bool {
		return slices.Index(order, out[i].Capability) < slices.Index(order, out[j].Capability)
	})
	return out
}

// AllowExplanation is one fetch allowlist entry, expanded.
type AllowExplanation struct {
	Pattern string
	// Summary reads as the object of a sentence: "…send it to <Summary>".
	Summary string
	// Allows and Refuses are hosts the guard really would and really would
	// not permit. They are checked against hostAllowed by test, so the screen
	// cannot promise a rule the guard does not apply.
	Allows  []string
	Refuses []string
}

// ExplainAllowPattern expands one allowlist entry into something a human can
// consent to. A wildcard is never shown as itself: "*.example.com" is a rule
// about an unbounded set of hosts, and an operator agreeing to the glyph is
// not agreeing to the set.
func ExplainAllowPattern(pattern string) AllowExplanation {
	p := strings.ToLower(strings.TrimSpace(pattern))
	out := AllowExplanation{Pattern: pattern}
	if err := ValidateAllowPattern(p); err != nil {
		out.Summary = fmt.Sprintf("%q, which is not a host this server can enforce — it matches nothing", pattern)
		return out
	}
	if base, ok := strings.CutPrefix(p, "*."); ok {
		out.Summary = "any subdomain of " + base + ", however deep — but not " + base + " itself"
		out.Allows = []string{"api." + base, "a.b." + base}
		out.Refuses = []string{base, base + ".example.invalid", "not" + base}
		return out
	}
	out.Summary = p + " and nothing else"
	out.Allows = []string{p}
	out.Refuses = []string{"sub." + p, p + ".example.invalid"}
	return out
}
