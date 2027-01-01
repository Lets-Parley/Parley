"""Bind release discovery to the checked inventory and the release workflow."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.request import urlopen

REPO = "Lets-Parley/Parley"
SITE = "https://www.letsparley.io"
VERSION = r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
FILE = "release.json"
BUNDLE = "release.sigstore.json"


def stable(release):
    return (re.fullmatch("v" + VERSION, release["tag_name"]) and
            release["draft"] is False and release["prerelease"] is False and
            re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ", release["published_at"] or ""))


def digest(release, name):
    [asset] = [a for a in release["assets"] if a["name"] == name]
    if asset["size"] <= 0 or not re.fullmatch("sha256:[0-9a-f]{64}", asset["digest"] or ""):
        raise ValueError(f"empty or unhashed asset: {name}")
    return asset["digest"]


def descriptor(release, commit, standard, fips, chart, migration):
    if not stable(release) or not re.fullmatch("[0-9a-f]{40}", commit) or migration <= 0:
        raise ValueError("missing stable release, source or migration")
    if any(not re.fullmatch("sha256:[0-9a-f]{64}", d) for d in (standard, fips, chart)):
        raise ValueError("invalid release digest")
    tag = release["tag_name"]
    manifests = [f"parley-{tag}-{kind}.yml" for kind in ("compose", "kubernetes")]
    return {
        "schemaVersion": 1, "version": tag[1:], "publishedAt": release["published_at"],
        "commit": commit, "images": {"standard": standard, "fips": fips},
        "chartDigest": chart, "manifests": {name: digest(release, name) for name in manifests},
        "migrationVersion": migration,
        "operatorActions": [
            "Check intervening release notes and compatibility requirements.",
            "Restore-test a backup and preserve the current build, configuration and keys.",
            "Upgrade with the selected image variant and verify every replica.",
        ],
        "documentation": {
            "releaseNotes": f"https://github.com/{REPO}/releases/tag/{tag}",
            "upgrade": f"{SITE}/operations/upgrading/",
            "recovery": f"{SITE}/operations/backups-and-recovery/",
        },
    }


def version(number):
    if not re.fullmatch(VERSION, number):
        raise ValueError("invalid stable version")
    return tuple(map(int, number.split(".")))


def newest(pages):
    ready = (r for page in pages for r in page if stable(r) and
             {FILE, BUNDLE} <= {a["name"] for a in r["assets"] if a["state"] == "uploaded"})
    return max(ready, key=lambda r: version(r["tag_name"][1:]), default=None)


def check_advance(current, candidate):
    if current is not None and current != candidate:
        if candidate is None or version(json.loads(candidate)["version"]) <= version(json.loads(current)["version"]):
            raise ValueError("refusing to remove, roll back or replace a published release")


def verify(directory, tag, commit, root=None):
    args = ["gh", "attestation", "verify", str(directory / FILE), "--repo", REPO,
            "--bundle", str(directory / BUNDLE), "--signer-workflow", f"{REPO}/.github/workflows/release.yml",
            "--source-ref", f"refs/tags/{tag}", "--source-digest", commit,
            "--predicate-type", "https://slsa.dev/provenance/v1"]
    if root:
        args.extend(["--custom-trusted-root", str(root)])
    subprocess.run(args, check=True)
    data = json.loads((directory / FILE).read_bytes())
    if data["schemaVersion"] != 1 or "v" + data["version"] != tag or data["commit"] != commit:
        raise ValueError("unexpected schema, release or commit")
    return data


def stage(destination):
    # The Pages workflow serializes selection and deployment. Only the first
    # deployment may lack an existing pointer.
    try:
        with urlopen(f"{SITE}/{FILE}", timeout=20) as response:
            current = response.read(65537)
    except HTTPError as error:
        if error.code != 404:
            raise
        current = None
    pages = subprocess.check_output(["gh", "api", "--paginate", "--slurp",
                                     f"repos/{REPO}/releases?per_page=100"])
    release = newest(json.loads(pages))
    if release is None:
        check_advance(current, None)
        return
    tag = release["tag_name"]
    with tempfile.TemporaryDirectory() as folder:
        directory = Path(folder)
        subprocess.run(["gh", "release", "download", tag, "--repo", REPO, "--dir", folder,
                        "--pattern", FILE, "--pattern", BUNDLE], check=True)
        for name in (FILE, BUNDLE):
            if "sha256:" + hashlib.sha256((directory / name).read_bytes()).hexdigest() != digest(release, name):
                raise ValueError(f"release asset changed: {name}")
        candidate = (directory / FILE).read_bytes()
        commit = subprocess.check_output(["gh", "api", f"repos/{REPO}/commits/{tag}",
                                          "--jq", ".sha"], text=True).strip()
        data = verify(directory, tag, commit)
        expected = descriptor(release, commit, data["images"]["standard"], data["images"]["fips"],
                              data["chartDigest"], data["migrationVersion"])
        # The release commit owns its operator instructions. An edit on main
        # must not silently rewrite or invalidate an earlier signed release.
        actions = data["operatorActions"]
        if not isinstance(actions, list) or not actions or not all(isinstance(a, str) and a.strip() for a in actions):
            raise ValueError("missing operator instructions")
        expected["operatorActions"] = actions
        if data != expected:
            raise ValueError("signed release does not match the published inventory")
        check_advance(current, candidate)
        for name in (FILE, BUNDLE):
            shutil.copyfile(directory / name, destination / name)


if __name__ == "__main__":
    command, *args = sys.argv[1:]
    if command == "inventory":
        metadata, commit, standard, fips, chart = args
        migrations = Path(__file__).resolve().parents[1] / "internal/db/migrations"
        latest = max(int(p.stem.split("_")[0]) for p in migrations.glob("*.sql"))
        data = descriptor(json.loads(Path(metadata).read_bytes()), commit, standard, fips, chart, latest)
        print(json.dumps(data, separators=(",", ":")))
    elif command == "stage":
        stage(Path(args[0]))
    elif command == "verify":
        folder, tag, commit, trusted_root = args
        verify(Path(folder), tag, commit, trusted_root)
    else:
        raise SystemExit("expected inventory, stage or verify")
