"""Custody checks: mixed product/expectation changes and exact-hash contract approvals.

Standalone on purpose: the pull-request workflow runs the base branch's copy of this
file, so it must not import the rest of the oracle package.
"""

import hashlib
import json
from pathlib import Path
import subprocess
import sys


def _contract_hash(contract):
    # Must stay identical to oracle.contract_hash.
    encoded = json.dumps(contract, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def unapproved_contracts(contracts_dir, approvals_dir):
    """IDs of public contracts without an approval record naming an approver and the exact current hash."""
    approvals = {path.stem.upper(): path for path in Path(approvals_dir).glob("*.json")}
    missing = []
    for path in sorted(Path(contracts_dir).glob("*.json")):
        identifier, approved = path.stem, False
        try:
            contract = json.loads(path.read_text(encoding="utf-8"))
            identifier = str(contract["id"])
            record = json.loads(approvals[identifier.upper()].read_text(encoding="utf-8"))
            approved = bool(str(record.get("approver") or "").strip()) and record.get("contract_sha256") == _contract_hash(contract)
        except (KeyError, ValueError, OSError):
            pass
        if not approved:
            missing.append(identifier)
    return sorted(missing)


def verify_approvals(root):
    missing = unapproved_contracts(Path(root) / "oracle/contracts", Path(root) / "oracle/approvals")
    if missing:
        print("Custody violation: contracts without an approval for their exact current hash: "
              + ", ".join(missing), file=sys.stderr)
        return 1
    print("Every public contract has an approval record for its exact current hash.")
    return 0


def mixed_changes(paths):
    expectation_prefixes = (
        "oracle/",
        "procurement-system/tests/evaluations/",
        "procurement-system/tests/synthetic-users/contracts/",
        ".github/CODEOWNERS",
        ".github/workflows/oracle-custody.yml",
        ".github/workflows/held-out.yml",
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
    if len(sys.argv) == 3 and sys.argv[1] == "verify-approvals":
        sys.exit(verify_approvals(sys.argv[2]))
    if len(sys.argv) != 3:
        sys.exit("Usage: python oracle/custody.py BASE HEAD | python oracle/custody.py verify-approvals REPOSITORY_ROOT")
    sys.exit(main(*sys.argv[1:]))
