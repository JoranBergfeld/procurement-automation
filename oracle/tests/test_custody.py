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
