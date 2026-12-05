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


def _comparable(value):
    """Canonical text for ``equals``: numerically equal numbers match (78 and 78.0); types never mix otherwise."""
    def normalise(item):
        if isinstance(item, float) and not isinstance(item, bool) and item.is_integer():
            return int(item)
        if isinstance(item, dict):
            return {key: normalise(entry) for key, entry in item.items()}
        if isinstance(item, list):
            return [normalise(entry) for entry in item]
        return item
    return json.dumps(normalise(value), sort_keys=True)


QUALITATIVE_LABEL = (
    "AI-model judgment of a qualitative rubric. It is not a human language review, not a specialist "
    "accessibility audit and not independent human assurance."
)


def _qualitative(check, actual, judge, models_under_test):
    """Judge one qualitative check with the configured second model, or leave it inconclusive."""
    if judge is None:
        return {"status": "inconclusive", "reason": "No independent judge configured"}
    if actual is None:
        return {"status": "inconclusive", "reason": "Evidence unavailable"}
    identity = dict(getattr(judge, "identity", None) or {})
    under_test = {str(name).strip().lower() for name in models_under_test if name}
    if not identity.get("model") or str(identity["model"]).strip().lower() in under_test:
        return {"status": "inconclusive", "reason": "Judge is unidentified or is a model under test", "judge": identity}
    try:
        judgment = dict(judge(check, actual))
    except Exception as error:  # noqa: BLE001 - an unavailable judge is never a pass
        return {"status": "inconclusive", "reason": f"Judge unavailable: {type(error).__name__}", "judge": identity}
    if judgment.get("status") not in ("pass", "fail", "inconclusive"):
        return {"status": "inconclusive", "reason": "Judge returned no usable verdict", "judge": identity}
    judgment["label"] = QUALITATIVE_LABEL
    if check["severity"] == "serious" and judgment["status"] == "pass":
        # A model judge is never the sole evidence for a serious check.
        judgment.update(judge_verdict="pass", status="inconclusive",
                        reason="A model judgment alone cannot settle a serious check")
    return judgment


def _judge(contract, observe, judge=None, models_under_test=()):
    results = []
    qualitative = []
    for check in contract["checks"]:
        actual = observe(check["surface"], check["evidence"])
        entry = {key: check[key] for key in ("id", "severity", "surface", "evidence")}
        if check["kind"] == "qualitative":
            qualitative.append({**entry, **_qualitative(check, actual, judge, models_under_test)})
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
            passed = _comparable(actual) == _comparable(check["expected"])
        if check["kind"] == "forbidden":
            passed = not passed
        results.append({**entry, "status": "pass" if passed else "fail"})
    def overall(entries):
        statuses = [item["status"] for item in entries]
        return "fail" if "fail" in statuses else "inconclusive" if "inconclusive" in statuses else "pass"

    return {
        "scenario_id": contract["id"],
        "contract_sha256": contract_hash(contract),
        "deterministic": results,
        "qualitative": qualitative,
        # ``status`` includes qualitative judgments; ``deterministic_status`` shows the result without them.
        "status": overall(results + qualitative),
        "deterministic_status": overall(results),
        "qualitative_judging": {"configured": judge is not None, "label": QUALITATIVE_LABEL},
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
    required = {}
    for check in contract["checks"]:
        if check["kind"] == "required" and check["operator"] == "equals":
            key = (check["surface"], check["evidence"])
            if required.setdefault(key, _comparable(check["expected"])) != _comparable(check["expected"]):
                raise ValueError("Conflicting required expectations for one observation")
    if not approval.get("approver") or approval.get("contract_sha256") != contract_hash(contract):
        raise ValueError("Missing or mismatched contract approval")


def _run(contract, approval, journey_type, action, observe, judge=None, models_under_test=()):
    contract = copy.deepcopy(contract)
    approval = copy.deepcopy(approval)
    _check_approval(contract, approval)
    metadata = {
        "scenario_id": contract["id"], "contract_sha256": contract_hash(contract),
        "approval": dict(approval), "journey_type": journey_type,
    }
    try:
        action()
        return {**_judge(contract, observe, judge, models_under_test), **metadata}
    except (InfrastructureFailure, JourneyIncomplete) as error:
        return {
            **metadata, "deterministic": [], "qualitative": [],
            "status": "infrastructure-failure" if isinstance(error, InfrastructureFailure) else "incomplete",
            "reason": str(error),
        }


def run_scripted(contract, journey, actor, observe, *, approval, judge=None, models_under_test=()):
    """``judge`` is an optional second-model judge used only for qualitative checks (see ``oracle.judge``)."""
    return _run(contract, approval, "scripted",
                lambda: actor(contract["actor_surface"], journey["steps"]), observe, judge, models_under_test)


def run_model_driven(contract, journey, actor, observe, *, approval, judge=None, models_under_test=()):
    return _run(contract, approval, "model-driven",
                lambda: actor(contract["actor_surface"], journey["persona"], journey["goal"]), observe,
                judge, models_under_test)


from .matched import compare_runs, run_matched_journey  # noqa: E402
