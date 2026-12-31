import json
import subprocess
import tempfile
import unittest
from pathlib import Path


class Policy(unittest.TestCase):
    def test_fips_evidence(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml").read_text()
        command = workflow.split("\n  go-fips:\n")[1].split("      - name: Reject skipped tests")[1]
        command = command.split("run: |", 1)[1].split("\n\n", 1)[0]
        event = dict(Action="pass", Package="github.com/lets-parley/parley/internal/api",
                     Test="TestFIPSModeDoesNotEnforceBecauseWebSocketSHA1")
        with tempfile.TemporaryDirectory() as directory:
            for events, passes in [([event], True), ([], False), ([dict(event, Test="other")], False),
                                   ([dict(event, Package="other")], False), ([dict(event, Action="fail")], False),
                                   ([event, dict(event, Action="skip", Test="other")], False)]:
                Path(directory, "test-output.json").write_text("\n".join(map(json.dumps, events)))
                result = subprocess.run(["bash", "-ec", command], cwd=directory, capture_output=True)
                self.assertEqual(result.returncode == 0, passes, events)

if __name__ == "__main__":
    unittest.main()
