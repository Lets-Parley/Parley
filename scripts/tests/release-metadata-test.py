"""Production Pages selection and provenance policy with synthetic release data."""
import hashlib
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import yaml
import release_metadata as metadata


def release(tag, **fields):
    return dict({
        "tag_name": tag, "published_at": "2026-12-11T23:37:40Z",
        "draft": False, "prerelease": False,
        "assets": [{"name": name, "state": "uploaded", "size": 1, "digest": "sha256:" + "f" * 64}
                   for name in ("release.json", "release.sigstore.json",
                                f"parley-{tag}-compose.yml", f"parley-{tag}-kubernetes.yml")]
    }, **fields)


class ReleaseTests(unittest.TestCase):
    def test_pages_choose_highest_stable_pair_across_pages(self):
        older = release("v0.9.9")
        winner = release("v0.10.0")
        partial = release("v0.11.0")
        partial["assets"].pop(0)
        pages = [[release("v0.12.0", draft=True), release("v0.12.1", prerelease=True),
                  release("v1.0.0-rc1"), partial], [winner, older]]
        self.assertEqual(metadata.newest(pages), winner)
        self.assertIsNone(metadata.newest([[partial]]))

    def test_incomplete_listing_or_changed_retry_cannot_overwrite_live_site(self):
        current = b'{"version":"0.10.0"}'
        for candidate in (None, b'{"version":"0.9.9"}', b'{"version":"0.10.0","changed":true}'):
            with self.assertRaises(ValueError):
                metadata.check_advance(current, candidate)
        metadata.check_advance(current, current)
        metadata.check_advance(current, b'{"version":"0.11.0"}')

    def test_reject_missing_inventory(self):
        for key, value in (("published_at", None), ("assets", []), ("draft", True),
                           ("prerelease", True), ("tag_name", "v1.2.3-beta")):
            with self.assertRaises(ValueError):
                metadata.descriptor(release("v1.2.3", **{key: value}), "a" * 40,
                                    "sha256:" + "1" * 64, "sha256:" + "2" * 64,
                                    "sha256:" + "3" * 64, 83)

    def test_selective_retries_are_guarded(self):
        workflows = Path(__file__).resolve().parents[2] / ".github/workflows"
        workflow = yaml.safe_load((workflows / "release.yml").read_text())
        self.assertIn("github.event.release.tag_name", workflow["concurrency"]["group"])
        for name, job in workflow["jobs"].items():
            if name == "publish-descriptor":
                continue
            if any(job.get("permissions", {}).get(key) == "write" for key in ("contents", "packages")):
                guard = job["steps"][0]["run"]
                for state, allowed in (("uploaded", False), ("starter", True)):
                    result = subprocess.run(["bash", "-eo", "pipefail", "-c",
                                             'gh() { cat; }\n' + guard],
                                            input=json.dumps({"assets": [{"name": "release.json", "state": state}]}),
                                            text=True, capture_output=True)
                    self.assertEqual(result.returncode == 0, allowed, name)
        jobs = yaml.safe_load((workflows / "site.yml").read_text())["jobs"]
        self.assertIn("github.run_attempt", jobs["build"]["outputs"]["attempt"])
        self.assertIn("needs.build.outputs.attempt == github.run_attempt", jobs["deploy"]["if"])

    def test_publication_requires_provenance_and_preserves_completed_retries(self):
        root = Path(__file__).resolve().parents[2]
        workflow = yaml.safe_load((root / ".github/workflows/release.yml").read_text())
        job = workflow["jobs"]["publish-descriptor"]
        self.assertIn("verify-release-inventory", job["needs"])
        self.assertNotIn("if", job)
        prior, signing, upload = job["steps"][-3:]
        for step in (signing, upload):
            self.assertEqual(step["if"], "steps.prior.outputs.completed != 'true'")
        self.assertNotIn("--clobber release.json", upload["run"])
        script = prior["run"] + '\nif ! grep -qx completed=true "$GITHUB_OUTPUT"; then\n' + upload["run"] + "fi\n"
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            fixture = release("v1.2.3")
            fixture["assets"] = fixture["assets"][2:]
            manifest = {a["name"]: a["digest"] for a in fixture["assets"]}
            body = {"publishedAt": fixture["published_at"], "manifests": manifest}
            (directory / "release.json").write_text(json.dumps(body))
            (directory / "proof").write_text("bundle")
            gh = directory / "gh"
            gh.write_text("""#!/bin/bash
set -eu
case "$1 $2" in
  "api repos/Lets-Parley/Parley/releases/tags/v1.2.3") cat remote.json ;;
  "api repos/Lets-Parley/Parley/commits/v1.2.3") echo "$SOURCE" ;;
  "attestation verify") test "$FAIL" = no ;;
  "api --method") test "$3" = DELETE && test "$4" = repos/Lets-Parley/Parley/releases/assets/42; echo starter >> uploads ;;
  "release upload") echo "${@: -1}" >> uploads ;;
  "release download") mkdir prior; cp release.json prior; cp proof prior/release.sigstore.json ;;
  *) exit 2 ;;
esac
""")
            gh.chmod(0o755)

            def publish(fail):
                (directory / "remote.json").write_text(json.dumps(fixture))
                (directory / "outputs").write_text("")
                return subprocess.run(["bash", "-e", "-c", script], cwd=directory, env={
                    "GITHUB_OUTPUT": "outputs",
                    "GITHUB_REPOSITORY": "Lets-Parley/Parley", "TAG": "v1.2.3", "SOURCE": "a" * 40,
                    "BUNDLE_PATH": "proof", "FAIL": fail, "PATH": folder + ":" + os.environ["PATH"]
                }, capture_output=True)

            uploads = directory / "uploads"
            self.assertNotEqual(publish("yes").returncode, 0)
            self.assertFalse(uploads.exists())
            fixture["assets"].append({"name": "release.json", "state": "starter", "id": 42})
            result = publish("no")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(uploads.read_text().splitlines(), ["starter", "release.sigstore.json", "release.json"])
            uploads.unlink()
            fixture["assets"].pop()
            fixture["assets"].extend([{"name": "release.json"}, {"name": "release.sigstore.json"}])
            result = publish("no")
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(uploads.exists())

    def test_staging_preserves_signed_bytes_and_refuses_tampering(self):
        candidate = release("v0.10.0")
        signed = {
            "schemaVersion": 1, "version": "0.10.0", "publishedAt": "2026-12-11T23:37:40Z",
            "commit": "a" * 40, "images": {"standard": "sha256:" + "1" * 64, "fips": "sha256:" + "2" * 64},
            "chartDigest": "sha256:" + "3" * 64, "migrationVersion": 83,
            "manifests": {"parley-v0.10.0-compose.yml": "sha256:" + "f" * 64,
                          "parley-v0.10.0-kubernetes.yml": "sha256:" + "f" * 64},
            "operatorActions": ["Review the upgrade procedure."],
            "documentation": {
                "releaseNotes": "https://github.com/Lets-Parley/Parley/releases/tag/v0.10.0",
                "upgrade": "https://www.letsparley.io/operations/upgrading/",
                "recovery": "https://www.letsparley.io/operations/backups-and-recovery/",
            }
        }
        files = {"release.json": json.dumps(signed, indent=2).encode(), "release.sigstore.json": b"proof"}
        for asset in candidate["assets"]:
            if asset["name"] in files:
                asset["digest"] = "sha256:" + hashlib.sha256(files[asset["name"]]).hexdigest()
        reject = False

        def gh(args, **kwargs):
            if args[1:3] == ["release", "download"]:
                for name, body in files.items():
                    (Path(args[args.index("--dir") + 1]) / name).write_bytes(body)
            elif args[1:3] == ["attestation", "verify"]:
                if reject:
                    raise subprocess.CalledProcessError(1, "gh")
            else:
                self.fail(args)

        def api(args, **kwargs):
            if "--paginate" in args:
                return json.dumps([[candidate], [release("v0.9.0")]])
            self.assertIn("repos/Lets-Parley/Parley/commits/v0.10.0", args)
            return "a" * 40

        with tempfile.TemporaryDirectory() as folder, patch.object(metadata, "urlopen",
                side_effect=lambda *args, **kwargs: io.BytesIO(b'{"version":"0.9.0"}')), \
                patch("subprocess.run", side_effect=gh), patch("subprocess.check_output", side_effect=api):
            destination = Path(folder)
            reject = True
            with self.assertRaises(subprocess.CalledProcessError):
                metadata.stage(destination)
            reject = False
            candidate["assets"][2]["digest"] = "sha256:" + "4" * 64
            with self.assertRaises(ValueError):
                metadata.stage(destination)
            self.assertEqual(list(destination.iterdir()), [])
            candidate["assets"][2]["digest"] = "sha256:" + "f" * 64
            metadata.stage(destination)
            self.assertEqual({f.name: f.read_bytes() for f in destination.iterdir()}, files)

    def test_offline_verifier_enforces_exact_identity_and_preserves_failure(self):
        with tempfile.TemporaryDirectory() as folder:
            directory = Path(folder)
            trusted = directory / "trusted.jsonl"
            with patch("subprocess.run", side_effect=subprocess.CalledProcessError(1, "gh")) as run:
                with self.assertRaises(subprocess.CalledProcessError):
                    metadata.verify(directory, "v1.2.3", "a" * 40, trusted)
                command = run.call_args.args[0]
                self.assertTrue(run.call_args.kwargs["check"])
                for option, value in {
                    "--source-ref": "refs/tags/v1.2.3", "--source-digest": "a" * 40,
                    "--signer-workflow": "Lets-Parley/Parley/.github/workflows/release.yml",
                    "--bundle": str(directory / "release.sigstore.json"),
                    "--custom-trusted-root": str(trusted)
                }.items():
                    self.assertEqual(command[command.index(option) + 1], value)


if __name__ == "__main__":
    unittest.main()
