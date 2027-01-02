import json
import os
from unittest.mock import patch
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ci_policy import eligible, check_gate


class Policy(unittest.TestCase):
    def test_gate(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        jobs = workflow.split("\n  gate:\n")[1].split("needs: [")[1].split("]")[0].split(", ")
        needs = {job: {"result":"success", "outputs":{}} for job in jobs}
        for job in ("go", "go-plugindev", "web"):
            needs[job]["outputs"]["suite"] = "success success" if job != "web" else "success success success success"
        needs["queue-proof"]["result"] = "skipped"
        check_gate(needs, "pull_request", "refs/pull/1/merge")
        check_gate(needs, "merge_group", "refs/heads/gh-readonly-queue/main/pr-1")
        for job in jobs:
            if job != "queue-proof":
                with self.assertRaises(ValueError):
                    check_gate({**needs, job: {"result":"skipped"}}, "pull_request", "")
        main = "refs/heads/main"
        needs["dependency-review"]["result"] = "skipped"
        needs["queue-proof"] = {"result":"success", "outputs":{"mode":"full"}}
        check_gate(needs, "push", main)
        needs["go"]["outputs"]["suite"] = "skipped skipped"
        with self.assertRaises(ValueError):
            check_gate(needs, "push", main)
        for job in ("go-fips", "guard-mutation", "docker-fips", "buildx-arg-passthrough"):
            needs[job]["result"] = "skipped"
        needs["web"]["outputs"]["suite"] = "skipped skipped skipped skipped"
        needs["go-plugindev"]["outputs"]["suite"] = "skipped skipped"
        needs["queue-proof"]["outputs"] = {"mode":"verified-push", "eligible":"true"}
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT="1"):
            check_gate(needs, "push", main)
        with patch.dict(os.environ, GITHUB_RUN_ATTEMPT="2"):
            with self.assertRaisesRegex(ValueError, "Re-run all jobs"):
                check_gate(needs, "push", main)
        with self.assertRaises(ValueError):
            check_gate(needs, "merge_group", main)
        needs["queue-proof"]["outputs"]["eligible"] = "false"
        with self.assertRaises(ValueError):
            check_gate(needs, "push", main)

    def test_queue(self):
        run = dict(id=1, run_attempt=1, head_sha="abc", workflow_id=2,
                   head_repository={"full_name":"a/b"}, event="merge_group",
                   head_branch="gh-readonly-queue/main/pr-1", conclusion="success",
                   status="completed", updated_at="2026-12-31T00:00:00Z")
        push = dict(run, created_at="2026-12-31T00:10:00Z", event="push", head_branch="main")
        gate = dict(name="required / gate", conclusion="success", run_attempt=1, run_id=1)
        self.assertTrue(eligible(push, [run], [gate]))
        self.assertFalse(eligible(dict(push, run_attempt=2), [run], [gate]))
        for runs in [[], [run, run], [dict(run, head_sha="def")],
                     [dict(run, conclusion="failure")], [dict(run, event="pull_request")],
                     [dict(run, updated_at="2026-12-30T23:59:59Z")]]:
            self.assertFalse(eligible(push, runs, [gate]))
        for jobs in [[], [dict(gate, run_attempt=2)], [dict(gate, conclusion="skipped")]]:
            self.assertFalse(eligible(push, [run], jobs))

if __name__ == "__main__":
    unittest.main()
