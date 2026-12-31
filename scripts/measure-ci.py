"""Print one JSON record per completed CI attempt, including observed cache messages."""
import argparse
import json
import subprocess
from datetime import datetime


def api(path):
    return subprocess.check_output(["gh", "api", f"repos/{args.repo}/actions/{path}"])


def seconds(start, end):
    return int((datetime.fromisoformat(end) - datetime.fromisoformat(start)).total_seconds())


def measure(run_id):
    run = json.loads(api(f"runs/{run_id}"))
    if run["path"] != ".github/workflows/ci.yml" or run["status"] != "completed":
        raise ValueError(f"Expected a completed CI run: {run_id}")
    for attempt in range(1, run["run_attempt"] + 1):
        path = f"runs/{run_id}/attempts/{attempt}"
        meta = json.loads(api(path))
        result = json.loads(api(path + "/jobs?per_page=100"))
        jobs = result["jobs"]
        if len(jobs) != result["total_count"]:
            raise ValueError("incomplete jobs page")
        start = meta["created_at"] if attempt == 1 else meta["run_started_at"]
        record = {k: meta[k] for k in ("id", "run_number", "event", "head_sha", "head_branch",
                                      "created_at", "run_attempt", "conclusion")}
        record.update(pr_numbers=[p["number"] for p in meta["pull_requests"]],
                      runner_seconds=0, gate_seconds=None, jobs=[])
        for job in jobs:
            item = {k: job[k] for k in ("id", "name", "conclusion", "started_at", "completed_at", "steps")}
            record["jobs"].append(item)
            if job["conclusion"] == "skipped" or not job["started_at"]:
                continue
            item["start_offset_seconds"] = seconds(start, job["started_at"])
            item["duration_seconds"] = seconds(job["started_at"], job["completed_at"])
            record["runner_seconds"] += item["duration_seconds"]
            if job["name"] == "required / gate":
                record["gate_seconds"] = seconds(start, job["completed_at"])
            if args.logs and any("actions/setup-" in step["name"] for step in job["steps"]):
                try:
                    lines = api(f"jobs/{job['id']}/logs").decode(errors="replace").splitlines()
                except subprocess.CalledProcessError:
                    item["cache_messages"] = None
                    continue
                item["cache_messages"] = [line for line in lines if any(
                    marker in line for marker in ("Cache restored from key:", "Cache not found for input keys:",
                                                  "Cache hit for:", "(cached)"))]
        print(json.dumps(record), flush=True)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--repo", default="Lets-Parley/Parley")
parser.add_argument("--logs", action="store_true")
parser.add_argument("run_ids", type=int, nargs="+")
args = parser.parse_args()
for identifier in args.run_ids:
    measure(identifier)
