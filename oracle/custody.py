"""Flag changes combining product implementation and evaluator expectations."""

import subprocess
import sys


def mixed_changes(paths):
    expectation_prefixes = (
        "oracle/",
        "procurement-system/tests/evaluations/",
        "procurement-system/tests/synthetic-users/contracts/",
    )
    expectations = any(path.startswith(expectation_prefixes) for path in paths)
    product = any(
        path.startswith(("procurement-system/", "sdk/"))
        and not path.startswith(expectation_prefixes)
        for path in paths
    )
    return product and expectations


def main(base, head):
    diff = subprocess.run(
        ["git", "diff", "--name-only", "--no-renames", "-z", f"{base}...{head}"],
        check=True, stdout=subprocess.PIPE,
    )
    paths = [path.decode("utf-8", errors="surrogateescape") for path in diff.stdout.split(b"\0") if path]
    if mixed_changes(paths):
        print("Custody violation: product and oracle expectations changed together.", file=sys.stderr)
        return 1
    print("No mixed product and expectation changes detected.")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit("Usage: python oracle/custody.py BASE HEAD")
    sys.exit(main(*sys.argv[1:]))
