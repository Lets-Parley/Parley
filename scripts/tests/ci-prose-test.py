import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ci_prose import candidate, git, prose


class Changes(unittest.TestCase):
    def test_git_ranges(self):
        with tempfile.TemporaryDirectory() as directory:
            previous = os.getcwd()
            try:
                os.chdir(directory)
                git("init", "-q")
                git("config", "user.email", "test@example.org")
                git("config", "user.name", "Test")
                def commit():
                    git("add", ".")
                    git("commit", "-qm", "fixture", "--allow-empty")
                    return git("rev-parse", "HEAD").decode().strip()

                base = commit()
                page = Path("docs/verification/demo.md")
                page.parent.mkdir(parents=True)
                page.write_text("test")
                head = commit()
                group = {"merge_group": {"base_sha": base, "head_sha": head}}
                self.assertTrue(candidate("merge_group", group))
                self.assertFalse(prose(base, base))
                self.assertFalse(prose(head, base))
                merge = git("commit-tree", "HEAD^{tree}", "-p", base, "-p", head, "-m", "merge").decode().strip()
                git("checkout", "-q", merge)
                self.assertFalse(candidate("merge_group", group))
                self.assertTrue(candidate("pull_request", {"pull_request":{"base":{"sha":base},"head":{"sha":head}}}))
                Path("main.go").write_text("package main")
                mixed = commit()
                self.assertFalse(prose(base, mixed))
                for source, tree in [(head, mixed), (mixed, head)]:
                    synthetic = git("commit-tree", tree + "^{tree}", "-p", base, "-p", source, "-m", "merge").decode().strip()
                    git("checkout", "-q", synthetic)
                    self.assertFalse(candidate("pull_request", {"pull_request":{"base":{"sha":base},"head":{"sha":source}}}))
                git("checkout", "-q", mixed)
                Path("main.go").rename(page.with_name("new.md"))
                renamed = commit()
                self.assertFalse(prose(mixed, renamed))
                page.unlink()
                page.symlink_to("new.md")
                self.assertFalse(prose(renamed, commit()))
            finally:
                os.chdir(previous)


if __name__ == "__main__":
    unittest.main()
