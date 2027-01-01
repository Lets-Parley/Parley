"""Validation shared by CI jobs."""
import json
import os
import sys


def audit(raw, allowed):
    report = json.loads(raw)
    if not isinstance(report, dict) or "error" in report or not isinstance(report.get("vulnerabilities"), dict):
        raise ValueError("invalid npm audit report")
    blocked, moderate = set(), set()
    severities = {"info", "low", "moderate", "high", "critical"}
    findings = report["vulnerabilities"]
    resolved = set()
    for name, vulnerability in findings.items():
        if vulnerability["severity"] not in severities:
            raise ValueError("invalid severity")
        via = vulnerability["via"]
        if not isinstance(via, list) or not via:
            raise ValueError("invalid advisory list")
        for advisory in via:
            if isinstance(advisory, str):
                if advisory not in findings:
                    raise ValueError("unknown dependency")
                continue
            severity = advisory["severity"]
            if severity not in severities:
                raise ValueError("invalid advisory severity")
            resolved.add(name)
            if severity in ("critical", "high", "moderate"):
                key = advisory["url"].rsplit("/", 1)[-1]
                if not key:
                    raise ValueError("missing advisory ID")
                (moderate if severity == "moderate" else blocked).add(key)
    while len(resolved) < len(findings):
        parents = {name for name in findings.keys() - resolved
                   if any(dep in resolved for dep in findings[name]["via"])}
        if not parents:
            raise ValueError("unresolved advisory references")
        resolved.update(parents)
    return sorted(blocked - allowed), sorted(moderate)


if __name__ == "__main__":
    command = sys.argv[1]
    if command == "audit":
        blocked, moderate = audit(sys.stdin.read(), set(sys.argv[2].split()))
        if os.path.basename(os.getcwd()) == "site":
            with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
                print("### Moderate documentation dependency advisories\n", file=summary)
                print("\n".join("- " + item for item in moderate) or "None reported.", file=summary)
        if blocked:
            sys.exit("High or critical advisories: " + ", ".join(blocked))
    else:
        sys.exit("unknown CI command")
