"""Validation shared by CI jobs."""
import json
import os
import subprocess
import sys
from datetime import datetime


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


def eligible(push, runs, jobs):
    if len(runs) != 1:
        return False
    run = runs[0]
    age = datetime.fromisoformat(push["created_at"]) - datetime.fromisoformat(run["updated_at"])
    gates = [j for j in jobs if j["name"] == "required / gate"]
    return (
        push["run_attempt"] == 1 and push["event"] == "push" and push["head_branch"] == "main"
        and run["head_repository"]["full_name"] == push["head_repository"]["full_name"]
        and run["workflow_id"] == push["workflow_id"] and run["head_sha"] == push["head_sha"]
        and run["event"] == "merge_group" and run["head_branch"].startswith("gh-readonly-queue/main/")
        and run["status"] == "completed" and run["conclusion"] == "success"
        and 0 <= age.total_seconds() <= 600 and len(gates) == 1
        and gates[0]["run_id"] == run["id"] and gates[0]["run_attempt"] == run["run_attempt"]
        and gates[0]["conclusion"] == "success"
    )


def lookup():
    env = os.environ

    def get(path):
        url = f"repos/{env['GITHUB_REPOSITORY']}/actions/{path}"
        return json.loads(subprocess.check_output(["gh", "api", url], timeout=15))

    try:
        push = get("runs/" + env["GITHUB_RUN_ID"])
        if push["head_sha"] != env["GITHUB_SHA"] or push["head_repository"]["full_name"] != env["GITHUB_REPOSITORY"]:
            return False
        result = get(f"workflows/{push['workflow_id']}/runs?event=merge_group&head_sha={push['head_sha']}")
        if result["total_count"] != 1:
            return False
        run, = result["workflow_runs"]
        attempt = f"runs/{run['id']}/attempts/{run['run_attempt']}"
        jobs = get(attempt + "/jobs?per_page=100")
        if jobs["total_count"] != len(jobs["jobs"]):
            return False
        return eligible(push, [run], jobs["jobs"])
    except (ValueError, KeyError, TypeError, AttributeError, OSError, subprocess.SubprocessError) as error:
        print("Queue evidence unavailable", type(error).__name__)
        return False


REUSED = {"go-fips", "guard-mutation", "docker-fips", "buildx-arg-passthrough"}
SUITES = {"go": 2, "go-plugindev": 2, "web": 4}


def check_gate(needs, event, ref):
    push = event == "push" and ref == "refs/heads/main"
    decision = needs["queue-proof"]
    mode = decision["outputs"].get("mode", "")
    if push:
        if decision["result"] != "success" or mode not in ("full", "verified-push"):
            raise ValueError("invalid push decision")
    elif decision["result"] != "skipped" or mode or event not in ("pull_request", "merge_group"):
        raise ValueError("unexpected event or decision")
    reduced = mode == "verified-push"
    if reduced and decision["outputs"].get("eligible") != "true":
        raise ValueError("missing queue evidence")
    if reduced and os.environ.get("GITHUB_RUN_ATTEMPT") != "1":
        raise ValueError("Re-run all jobs to refresh queue evidence on a retry")
    required = REUSED | SUITES.keys() | {"site", "dependency-review", "dco", "docker",
                                         "container-scan", "plugin-ceremonies"}
    if set(needs) != required | {"queue-proof"}:
        raise ValueError("unexpected gate dependencies")
    for name in required:
        skip = (push and name == "dependency-review") or (reduced and name in REUSED)
        if needs[name]["result"] != ("skipped" if skip else "success"):
            raise ValueError(f"unexpected job result for {name}")
        if name in SUITES:
            expected = ["skipped" if reduced else "success"] * SUITES[name]
            if needs[name]["outputs"].get("suite", "").split() != expected:
                raise ValueError(f"unexpected suite outcomes for {name}")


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
    elif command == "gate":
        check_gate(json.loads(os.environ["NEEDS"]), os.environ["GITHUB_EVENT_NAME"], os.environ["GITHUB_REF"])
    elif command == "queue":
        match = lookup()
        mode = "verified-push" if match and os.environ.get("REUSE_QUEUE") == "true" else "full"
        print(f"Queue match={match}, mode={mode}")
        with open(os.environ["GITHUB_OUTPUT"], "a") as output:
            print(f"eligible={str(match).lower()}\nmode={mode}", file=output)
    else:
        sys.exit("unknown CI command")
