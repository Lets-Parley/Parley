"""Report narrow documentation candidates without controlling CI scheduling."""
import json
import os
import re
import subprocess
from pathlib import Path


def git(*args):
    return subprocess.check_output(["git", *args])


def prose(base, head):
    raw = git("diff", "--no-ext-diff", "--no-renames", "--raw", "-z", base, head, "--")
    if not raw or not raw.endswith(b"\0"):
        return False
    fields = raw[:-1].split(b"\0")
    if len(fields) % 2:
        return False
    for header, path in zip(fields[::2], fields[1::2]):
        old, new, _, _, status = header.split()
        if new != b"100644" or (old, status) not in {(b":000000", b"A"), (b":100644", b"M")}:
            return False
        if not re.fullmatch(rb"(?:docs/(?:benchmarks|verification|integrations)/[A-Za-z0-9_-]+|CONTRIBUTING|ROADMAP)\.md", path):
            return False
    return True


def candidate(event, payload):
    if event == "pull_request":
        pr = payload[event]
        base, head = pr["base"]["sha"], pr["head"]["sha"]
    elif event == "merge_group":
        base, head = payload[event]["base_sha"], payload[event]["head_sha"]
    else:
        return False
    if not all(re.fullmatch("[0-9a-f]{40}", sha) for sha in (base, head)):
        return False
    checkout = git("rev-parse", "HEAD").decode().strip()
    if event == "merge_group":
        return head == checkout and prose(base, head)
    if git("show", "-s", "--format=%P", "HEAD").decode().split() != [base, head]:
        return False
    ancestor, = git("merge-base", "--all", base, head).decode().splitlines()
    return prose(ancestor, head) and prose(base, checkout)


if __name__ == "__main__":
    try:
        match = candidate(os.environ["GITHUB_EVENT_NAME"], json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text()))
    except (OSError, subprocess.CalledProcessError, ValueError, TypeError, KeyError):
        match = "unknown"
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary:
        print("Documentation-only candidate (observation only):", match, file=summary)
