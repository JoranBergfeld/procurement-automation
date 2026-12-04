"""Run a matched scripted/model-driven journey pair: python -m matched_journeys MATCH-001 --evidence-dir DIR"""
import argparse
import json
import sys

from . import SUPPORTED_SCENARIOS, run_matched_pair
from .browser import configured_channel
from .model_client import from_env


def main(argv=None):
    parser = argparse.ArgumentParser(prog="python -m matched_journeys")
    parser.add_argument("scenario", choices=SUPPORTED_SCENARIOS)
    parser.add_argument("--evidence-dir", required=True, help="Directory outside the environment for preserved evidence")
    parser.add_argument("--max-turns", type=int, default=8)
    args = parser.parse_args(argv)
    report = run_matched_pair(args.scenario, evidence_dir=args.evidence_dir, model_client=from_env(),
                                  browser_channel=configured_channel(), max_turns=args.max_turns)
    print(json.dumps({key: report[key] for key in
                      ("run_id", "classification", "prerequisites_unavailable", "cleanup_failures",
                       "evidence_directory")}, indent=2))
    return 0 if report["classification"] == "pass" else 1


if __name__ == "__main__":
    sys.exit(main())
