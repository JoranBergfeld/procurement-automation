"""python -m campaign_oracle --evidence-dir <dir> --output-dir <dir>

Exit codes: 0 the evidence was judged (read the result; it is not a pass by itself), 1 a contract check failed,
2 no campaign evidence was found.
"""

import argparse
import json
import sys

from . import evaluate


def main(argv=None):
    parser = argparse.ArgumentParser(prog="campaign_oracle", description="Judge preserved campaign evidence with the scenario oracle.")
    parser.add_argument("--evidence-dir", required=True, help="Directory holding the retrieved campaigns/<id>/ evidence")
    parser.add_argument("--output-dir", required=True, help="Directory for the content-free results")
    arguments = parser.parse_args(argv)
    report = evaluate(arguments.evidence_dir, arguments.output_dir)
    print(json.dumps({key: report[key] for key in ("campaigns", "evidence_found", "status_counts", "evidence_adapter_status")}, sort_keys=True))
    if not report["evidence_found"]:
        return 2
    return 1 if report["status_counts"].get("fail") else 0


if __name__ == "__main__":
    sys.exit(main())
