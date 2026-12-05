"""Scenario oracle public interface."""

import copy
import hashlib
import json
from pathlib import Path

from jsonschema import Draft202012Validator


_SCHEMA = json.loads((Path(__file__).parent / "contract.schema.json").read_text(encoding="utf-8"))
_VALIDATOR = Draft202012Validator(_SCHEMA)


class InfrastructureFailure(Exception):
    """The test infrastructure could not run the journey."""


class JourneyIncomplete(Exception):
    """The actor did not finish the journey."""


class CustodyUnavailable(Exception):
    """The private custody location could not be read or written."""


def contract_hash(contract):
    encoded = json.dumps(contract, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()


def _judge(contract, observe):
    results = []
    qualitative = []
    for check in contract["checks"]:
        actual = observe(check["surface"], check["evidence"])
        entry = {key: check[key] for key in ("id", "severity", "surface", "evidence")}
        if check["kind"] == "qualitative":
            qualitative.append({**entry, "status": "inconclusive", "reason": "No independent judge configured"})
            continue
        if actual is None:
            results.append({**entry, "status": "inconclusive", "reason": "Evidence unavailable"})
            continue
        if check["operator"] == "contains":
            if not isinstance(actual, str):
                results.append({**entry, "status": "inconclusive", "reason": "Evidence is not text"})
                continue
            passed = check["expected"] in actual
        else:
            passed = json.dumps(actual, sort_keys=True) == json.dumps(check["expected"], sort_keys=True)
        if check["kind"] == "forbidden":
            passed = not passed
        results.append({**entry, "status": "pass" if passed else "fail"})
    statuses = [item["status"] for item in results + qualitative]
    return {
        "scenario_id": contract["id"],
        "contract_sha256": contract_hash(contract),
        "deterministic": results,
        "qualitative": qualitative,
        "status": "fail" if "fail" in statuses else "inconclusive" if "inconclusive" in statuses else "pass",
    }


def _check_approval(contract, approval):
    errors = sorted(_VALIDATOR.iter_errors(contract), key=lambda error: list(map(str, error.path)))
    if errors:
        raise ValueError(f"Invalid contract: {errors[0].message}")
    for collection in ("actors", "fixtures", "checks"):
        ids = [item["id"] for item in contract[collection]]
        if len(set(ids)) != len(ids):
            raise ValueError(f"Duplicate {collection} id")
    canaries = [item["canary"] for item in contract["fixtures"] if "canary" in item]
    if len(canaries) != len(set(canaries)):
        raise ValueError("Fixture canaries must be unique")
    if any(check["severity"] == "serious" for check in contract["checks"]) and not any(
        check["severity"] == "serious" and check["kind"] != "qualitative" for check in contract["checks"]
    ):
        raise ValueError("Serious checks require deterministic evidence")
    if not approval.get("approver") or approval.get("contract_sha256") != contract_hash(contract):
        raise ValueError("Missing or mismatched contract approval")


def _run(contract, approval, journey_type, action, observe):
    contract = copy.deepcopy(contract)
    approval = copy.deepcopy(approval)
    _check_approval(contract, approval)
    metadata = {
        "scenario_id": contract["id"], "contract_sha256": contract_hash(contract),
        "approval": dict(approval), "journey_type": journey_type,
    }
    try:
        action()
        return {**_judge(contract, observe), **metadata}
    except (InfrastructureFailure, JourneyIncomplete) as error:
        return {
            **metadata, "deterministic": [], "qualitative": [],
            "status": "infrastructure-failure" if isinstance(error, InfrastructureFailure) else "incomplete",
            "reason": str(error),
        }


def run_scripted(contract, journey, actor, observe, *, approval):
    return _run(contract, approval, "scripted",
                lambda: actor(contract["actor_surface"], journey["steps"]), observe)


def run_model_driven(contract, journey, actor, observe, *, approval):
    return _run(contract, approval, "model-driven",
                lambda: actor(contract["actor_surface"], journey["persona"], journey["goal"]), observe)


from .matched import compare_runs, run_matched_journey  # noqa: E402
