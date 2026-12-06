"""Fail when a repository Dockerfile uses an unpinned base image."""

import os
from pathlib import Path
import re
import subprocess
import sys


IMAGE_DIGEST = re.compile(r"^[^@\s$]+@sha256:[0-9a-f]{64}$")
ESCAPE_DIRECTIVE = re.compile(r"#\s*escape\s*=\s*([\\`])\s*", re.IGNORECASE)


def dockerfile_paths(root):
    result = subprocess.run(
        ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        cwd=root,
        check=True,
        stdout=subprocess.PIPE,
    )
    paths = set()
    for raw_path in result.stdout.split(b"\0"):
        if not raw_path:
            continue
        path = Path(os.fsdecode(raw_path))
        name = path.name.lower()
        if any(name == prefix or name.startswith(prefix + ".") or name.endswith("." + prefix)
               for prefix in ("dockerfile", "containerfile")):
            paths.add(path)
    return sorted(paths)


def check_dockerfile(text, path):
    errors = []
    escape = "\\"
    instruction = ""
    start_line = 0
    from_count = 0
    seen_instruction = False

    for line_number, line in enumerate(text.splitlines(), 1):
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("#"):
            directive = ESCAPE_DIRECTIVE.fullmatch(stripped)
            if directive and not seen_instruction:
                escape = directive.group(1)
            continue

        seen_instruction = True
        if not instruction:
            start_line = line_number
        trailing_escapes = len(stripped) - len(stripped.rstrip(escape))
        continued = trailing_escapes % 2 == 1
        fragment = stripped[:-1] if continued else stripped
        instruction += fragment.strip() + " "
        if continued:
            continue

        words = instruction.split()
        if words and words[0].lower() == "from":
            from_count += 1
            args = words[1:]
            if args and args[0].startswith("--platform="):
                args = args[1:]
            valid = (
                len(args) in (1, 3)
                and IMAGE_DIGEST.fullmatch(args[0])
                and (len(args) == 1 or args[1].lower() == "as")
            )
            if not valid:
                errors.append(
                    f"{path}:{start_line}: FROM must use an image pinned to a full sha256 digest"
                )
        instruction = ""

    if instruction:
        errors.append(f"{path}:{start_line}: incomplete Dockerfile instruction")
    if not from_count:
        errors.append(f"{path}: no FROM instruction found")
    return errors


def main():
    root = Path(__file__).resolve().parents[2]
    paths = dockerfile_paths(root)
    if not paths:
        print("No repository Dockerfiles found.", file=sys.stderr)
        return 1

    errors = []
    for path in paths:
        errors.extend(check_dockerfile((root / path).read_text(encoding="utf-8"), repr(str(path))))
    if errors:
        print("\n".join(errors), file=sys.stderr)
        return 1
    print(f"Checked {len(paths)} Dockerfile(s); every FROM uses a sha256 digest.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
