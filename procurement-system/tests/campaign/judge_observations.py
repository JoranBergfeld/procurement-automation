"""Judges preserved campaign observations with the repository's oracle. Local cross-check only.

Usage: python judge_observations.py <campaign evidence directory> [scenario-id ...]

Reads tenders/<scenario>/<mode>/oracle-observations.json and run-record.json as the campaign runner wrote them.
The oracle's contracts and approvals are read, never changed. Evidence here is not independently protected, so a
pass is not acceptance of the ticket.
"""

import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.dont_write_bytecode = True  # importing the oracle must not leave files under oracle/
from oracle import InfrastructureFailure, JourneyIncomplete, run_model_driven, run_scripted  # noqa: E402


def load(name, folder):
    matches = [path for path in (ROOT / "oracle" / folder).glob("*.json") if path.stem.lower() == name.lower()]
    if len(matches) != 1:
        raise SystemExit(f"Expected one {folder} file for {name}, found {len(matches)}")
    return json.loads(matches[0].read_text(encoding="utf-8"))


def judge(run_directory):
    record = json.loads((run_directory / "run-record.json").read_text(encoding="utf-8"))
    observations = json.loads((run_directory / "oracle-observations.json").read_text(encoding="utf-8"))
    contract = load(observations["contract_id"], "contracts")
    approval = load(observations["contract_id"], "approvals")
    values = {(item["surface"], item["evidence"]): item.get("value") for item in observations["observations"] if item["available"]}

    def actor(*_):
        # The journey already ran; its recorded status decides whether the oracle may judge the observations.
        if record["status"] == "infrastructure-failure":
            raise InfrastructureFailure(record.get("reason") or "infrastructure failure")
        if record["status"] != "completed":
            raise JourneyIncomplete(record.get("reason") or "journey incomplete")

    def observe(surface, evidence):
        return values.get((surface, evidence))

    if observations["mode"] == "scripted":
        return run_scripted(contract, {"steps": []}, actor, observe, approval=approval)
    return run_model_driven(contract, {"persona": "", "goal": ""}, actor, observe, approval=approval)


def whole_numbers_as_integers(value):
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, list):
        return [whole_numbers_as_integers(item) for item in value]
    if isinstance(value, dict):
        return {key: whole_numbers_as_integers(item) for key, item in value.items()}
    return value


def diagnose(run_directory, check):
    """Explains a failed equality check. A diagnostic only; it never changes the oracle's verdict.

    The oracle compares JSON text, so 78 and 78.0 differ. Observations written by Node cannot carry 78.0.
    """
    observations = json.loads((run_directory / "oracle-observations.json").read_text(encoding="utf-8"))
    expected = next((item for item in load(observations["contract_id"], "contracts")["checks"] if item["id"] == check["id"]), None)
    observed = next((item.get("value") for item in observations["observations"]
                     if item["surface"] == check["surface"] and item["evidence"] == check["evidence"] and item["available"]), None)
    if check["status"] != "fail" or expected is None or expected.get("operator") != "equals" or expected["kind"] == "forbidden":
        return ""
    same = json.dumps(whole_numbers_as_integers(observed), sort_keys=True) == json.dumps(whole_numbers_as_integers(expected["expected"]), sort_keys=True)
    return ("| diagnostic: the values are equal as numbers; the contract writes whole numbers as floats (for example 78.0) and the observation file has 78"
            if same else "| diagnostic: the values differ")


def main():
    root = Path(sys.argv[1])
    wanted = set(sys.argv[2:])
    overall = 0
    for run_directory in sorted(path.parent for path in root.glob("tenders/*/*/oracle-observations.json")):
        scenario, mode = run_directory.parent.name, run_directory.name
        if wanted and scenario not in wanted:
            continue
        result = judge(run_directory)
        checks = result["deterministic"] + result["qualitative"]
        counts = {status: sum(1 for check in checks if check["status"] == status) for status in ("pass", "fail", "inconclusive")}
        print(f"{result['scenario_id']} {mode}: {result['status']} "
              f"(pass {counts['pass']}, fail {counts['fail']}, inconclusive {counts['inconclusive']}; contract {result['contract_sha256'][:12]})")
        for check in checks:
            if check["status"] != "pass":
                print(f"  {check['status']}: {check['id']} [{check['surface']}] {check.get('reason', '')}{diagnose(run_directory, check)}")
        if result["status"] != "pass":
            overall = 1
    return overall


if __name__ == "__main__":
    sys.exit(main())
