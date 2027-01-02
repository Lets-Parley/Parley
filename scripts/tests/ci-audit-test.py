import json
import subprocess
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from ci_policy import audit


class Policy(unittest.TestCase):
    def test_invalid_findings(self):
        with self.assertRaises(ValueError):
            audit('{"error":"offline","vulnerabilities":{}}', set())
        for via in [[], ["missing"], ["dep"], [{"severity":"other"}]]:
            with self.assertRaises(ValueError):
                audit(json.dumps({"vulnerabilities":{"dep":{"severity":"critical","via":via}}}), set())

    def test_allow_list(self):
        report = {"vulnerabilities":{"parent":{"severity":"high","via":["dep"]},
                                    "dep":{"severity":"high","via":[{"severity":"high","url":"https://example.org/id"}]}}}
        result = subprocess.run([sys.executable, str(Path(__file__).resolve().parents[1] / "ci_policy.py"),
                                 "audit", "another id"], input=json.dumps(report), text=True)
        self.assertEqual(result.returncode, 0)

    def test_audit(self):
        for value in ["", " ", "{", "{}", '{"vulnerabilities":[]}', '{}{}']:
            with self.assertRaises(ValueError):
                audit(value, {"allowed"})
        self.assertEqual(audit('{"vulnerabilities":{}}', set()), ([], []))
        report = {"vulnerabilities":{"dep":{"severity":"critical","via":[
            {"severity":s,"url":"https://example.org/"+s}
            for s in ["critical","high","moderate"]]}}}
        self.assertEqual(audit(json.dumps(report), {"high"}), (["critical"], ["moderate"]))


if __name__ == "__main__":
    unittest.main()
