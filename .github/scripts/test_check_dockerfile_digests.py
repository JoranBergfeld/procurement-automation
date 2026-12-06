from pathlib import Path
import subprocess
import tempfile
import unittest

from check_dockerfile_digests import check_dockerfile, dockerfile_paths


DIGEST = "a" * 64


class DockerfileDigestTests(unittest.TestCase):
    def test_accepts_pinned_images_and_multiline_platforms(self):
        text = (
            "# escape=`\n"
            f"FROM --platform=$TARGETPLATFORM `\n node:24@sha256:{DIGEST} AS build\n"
            f"from node:24@sha256:{DIGEST}\n"
        )
        self.assertEqual(check_dockerfile(text, "Dockerfile"), [])
        self.assertEqual(
            check_dockerfile(f"FROM \\\n node:24@sha256:{DIGEST} AS build\n", "Dockerfile"),
            [],
        )

    def test_rejects_unpinned_or_malformed_images_in_any_stage(self):
        for image in (
            "node:24",
            "node:24@sha256:1234",
            f"node:24@sha256:{DIGEST}extra",
            f"${{BASE}}@sha256:{DIGEST}",
            "--platform=linux/amd64 node:24",
        ):
            with self.subTest(image=image):
                text = f"FROM node:24@sha256:{DIGEST} AS build\nfrom {image}\n"
                errors = check_dockerfile(text, "Dockerfile")
                self.assertEqual(len(errors), 1)
                self.assertIn("Dockerfile:2:", errors[0])

    def test_rejects_missing_or_incomplete_from(self):
        self.assertTrue(check_dockerfile("# FROM node:24\n", "Dockerfile"))
        self.assertTrue(check_dockerfile("FROM \\\n", "Dockerfile"))

    def test_discovers_tracked_and_new_dockerfiles_but_not_ignored_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            subprocess.run(["git", "init", "-q"], cwd=root, check=True)
            (root / ".gitignore").write_text("node_modules/\n", encoding="utf-8")
            (root / "Dockerfile").write_text("", encoding="utf-8")
            (root / "build").mkdir()
            (root / "build" / "Dockerfile.release").write_text("", encoding="utf-8")
            (root / "node_modules").mkdir()
            (root / "node_modules" / "Dockerfile").write_text("", encoding="utf-8")
            subprocess.run(["git", "add", "Dockerfile"], cwd=root, check=True)
            self.assertEqual(
                set(dockerfile_paths(root)),
                {Path("Dockerfile"), Path("build") / "Dockerfile.release"},
            )


if __name__ == "__main__":
    unittest.main()
