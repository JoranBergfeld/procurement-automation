import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from oracle.custody import mixed_changes


class CustodyTests(unittest.TestCase):
    def test_git_diff_flags_product_file_moved_into_oracle(self):
        checker = Path(__file__).resolve().parents[1] / "custody.py"
        with tempfile.TemporaryDirectory() as directory:
            env = {**os.environ, "GIT_AUTHOR_NAME": "Test", "GIT_AUTHOR_EMAIL": "test@example.test",
                   "GIT_COMMITTER_NAME": "Test", "GIT_COMMITTER_EMAIL": "test@example.test"}

            def git(*args):
                return subprocess.run(["git", "-c", "commit.gpgsign=false", *args], cwd=directory, env=env, check=True,
                                      capture_output=True, text=True).stdout.strip()

            git("init", "--quiet")
            source = Path(directory) / "procurement-system/src/feature.txt"
            source.parent.mkdir(parents=True)
            source.write_text("synthetic", encoding="utf-8")
            git("add", ".")
            git("commit", "--quiet", "-m", "base")
            base = git("rev-parse", "HEAD")
            target = Path(directory) / "oracle/contracts/moved.txt"
            target.parent.mkdir(parents=True)
            source.rename(target)
            git("add", "-A")
            git("commit", "--quiet", "-m", "move")
            result = subprocess.run([sys.executable, str(checker), base, "HEAD"],
                                    cwd=directory, capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("Custody violation", result.stderr)

    def test_product_and_expectation_changes_are_flagged(self):
        self.assertTrue(mixed_changes([
            "procurement-system/src/tendering/offer.py",
            "oracle/contracts/submission.json",
        ]))
        self.assertTrue(mixed_changes([
            "sdk/src/client.py",
            "procurement-system/tests/evaluations/offer.json",
        ]))
        self.assertFalse(mixed_changes(["oracle/contracts/submission.json", "docs/spec.md"]))
        self.assertFalse(mixed_changes(["procurement-system/src/offer.py", "sdk/src/client.py"]))
        # Custody configuration is an expectation path: it cannot change together with product code.
        self.assertTrue(mixed_changes(["procurement-system/src/offer.py", ".github/workflows/held-out.yml"]))
        self.assertTrue(mixed_changes(["procurement-system/src/offer.py", ".github/CODEOWNERS"]))
        self.assertFalse(mixed_changes([".github/workflows/held-out.yml", "oracle/heldout.py", "docs/decisions/x.md"]))

    def test_every_public_contract_has_an_approval_for_its_exact_current_hash(self):
        from oracle.custody import unapproved_contracts
        root = Path(__file__).resolve().parents[1]
        self.assertEqual(unapproved_contracts(root / "contracts", root / "approvals"), [])

    def test_changed_or_new_contract_without_a_matching_approval_is_reported(self):
        import json
        from oracle import contract_hash
        from oracle.custody import unapproved_contracts
        checker = Path(__file__).resolve().parents[1] / "custody.py"
        with tempfile.TemporaryDirectory() as directory:
            contracts, approvals = Path(directory) / "oracle/contracts", Path(directory) / "oracle/approvals"
            contracts.mkdir(parents=True)
            approvals.mkdir()
            for name in ("KEPT-001", "CHANGED-001", "NEW-001"):
                contract = {"id": name, "intent": "õ synthetic", "checks": [{"expected": 1.5}]}
                (contracts / f"{name.lower()}.json").write_text(json.dumps(contract), encoding="utf-8")
                if name != "NEW-001":
                    (approvals / f"{name}.json").write_text(json.dumps(
                        {"approver": "maintainer", "contract_sha256": contract_hash(contract)}), encoding="utf-8")
            changed = json.loads((contracts / "changed-001.json").read_text(encoding="utf-8"))
            changed["checks"][0]["expected"] = 2
            (contracts / "changed-001.json").write_text(json.dumps(changed), encoding="utf-8")
            (approvals / "KEPT-001.json").write_text(json.dumps(
                {"approver": "", "contract_sha256": json.loads((approvals / "KEPT-001.json").read_text())["contract_sha256"]}))
            self.assertEqual(unapproved_contracts(contracts, approvals), ["CHANGED-001", "KEPT-001", "NEW-001"])
            result = subprocess.run([sys.executable, str(checker), "verify-approvals", directory], capture_output=True, text=True)
            self.assertEqual(result.returncode, 1)
            self.assertIn("CHANGED-001", result.stderr)
