"""Run metadata and comparison for matched synthetic journeys."""

from copy import deepcopy
from datetime import datetime, timezone
import time

from . import (
    InfrastructureFailure,
    JourneyIncomplete,
    _VALIDATOR,
    _check_approval,
    _judge,
    contract_hash,
)


_COMPARISON_FIELDS = (
    "contract_sha256",
    "scenario_intent",
    "environment_profile",
    "application_version",
    "policy_version",
    "input_profile",
    "evidence_requirements",
)
_REQUIRED_METADATA = _COMPARISON_FIELDS


def _validate_contract(contract):
    errors = sorted(_VALIDATOR.iter_errors(contract), key=lambda error: list(map(str, error.path)))
    if errors:
        raise ValueError(f"Invalid contract: {errors[0].message}")


def run_matched_journey(
    contract,
    *,
    mode,
    journey,
    actor,
    observe,
    metadata,
    approval=None,
):
    """Run one journey; only the observer supplies evidence for its outcome."""
    if mode not in ("scripted", "model-driven"):
        raise ValueError("mode must be scripted or model-driven")
    _validate_contract(contract)
    if approval is not None:
        _check_approval(contract, approval)

    contract = deepcopy(contract)
    journey = deepcopy(journey)
    metadata = deepcopy(metadata)
    contract_digest = contract_hash(contract)
    measured_cost = metadata.get("cost")
    cost = {
        "currency": None,
        "amount": None,
        "input_tokens": None,
        "output_tokens": None,
        "compute_seconds": None,
        **(measured_cost if isinstance(measured_cost, dict) else {}),
    }
    record = {
        "mode": mode,
        "scenario_id": contract["id"],
        "scenario_intent": contract["intent"],
        "contract_sha256": contract_digest,
        "expectations_status": (
            "draft-unapproved" if approval is None else "approval-record-present-unverified"
        ),
        "approval_assertion": deepcopy(approval),
        "environment_profile": metadata["environment_profile"],
        "application_version": metadata["application_version"],
        "policy_version": metadata["policy_version"],
        "input_profile": metadata["input_profile"],
        "evidence_requirements": list(metadata["evidence_requirements"]),
        "execution_conditions": metadata.get("execution_conditions", {}),
        "adapter_status": metadata.get("adapter_status", "not-configured"),
        "evidence_adapter_status": metadata.get("evidence_adapter_status", "not-configured"),
        "model_runtime_status": metadata.get(
            "model_runtime_status", "not-configured" if mode == "model-driven" else "not-applicable"
        ),
        "model": metadata.get(
            "model",
            {"provider": "unknown", "name": "unknown", "version": "unknown",
             "identity_verified": False} if mode == "model-driven" else None,
        ),
        "started_at": datetime.now(timezone.utc).isoformat(),
        "duration_seconds": None,
        "evidence_collection_seconds": 0.0,
        "total_duration_seconds": None,
        "cost": cost,
        "job_exit_code": None,
        "execution_status": "incomplete",
        "deterministic": [],
        "qualitative": [],
        "independent_evidence": [],
        "coverage": {"checks": 0, "total": len(contract["checks"]), "ratio": 0.0},
    }

    start = time.perf_counter()
    actor_finished = False
    evidence_start = None
    observed = {}

    def record_evidence():
        judged = _judge(
            contract,
            lambda surface, evidence: observed.get((surface, evidence)),
        )
        record["deterministic"] = judged["deterministic"]
        record["qualitative"] = judged["qualitative"]
        covered = sum(
            observed.get((check["surface"], check["evidence"])) is not None
            for check in contract["checks"]
        )
        total = len(contract["checks"])
        record["coverage"] = {
            "checks": covered,
            "total": total,
            "ratio": covered / total if total else 0.0,
        }
        references = metadata.get("evidence_references", {})
        record["independent_evidence"] = [
            {
                "check_id": check["id"],
                "surface": check["surface"],
                "evidence": check["evidence"],
                "available": observed.get((check["surface"], check["evidence"])) is not None,
                "reference": references.get(check["id"]),
            }
            for check in contract["checks"]
        ]
        record["exploratory_assessment"] = judged["status"]

    try:
        if mode == "scripted":
            action_result = actor(contract["actor_surface"], journey["steps"])
        else:
            action_result = actor(
                contract["actor_surface"], journey["persona"], journey["goal"]
            )
        if isinstance(action_result, dict) and isinstance(action_result.get("job_exit_code"), int):
            record["job_exit_code"] = action_result["job_exit_code"]
        record["execution_status"] = "completed"
        record["duration_seconds"] = time.perf_counter() - start
        actor_finished = True
        evidence_start = time.perf_counter()
        for check in contract["checks"]:
            key = (check["surface"], check["evidence"])
            if key not in observed:
                observed[key] = observe(*key)
            record_evidence()
        if approval is None:
            record["outcome_status"] = "inconclusive"
            record["outcome_reason"] = "Contract expectations are unapproved drafts"
        else:
            record["outcome_status"] = record["exploratory_assessment"]
    except JourneyIncomplete as error:
        record["execution_status"] = "incomplete"
        record["outcome_status"] = "incomplete"
        record["outcome_reason"] = str(error)
    except InfrastructureFailure as error:
        record["execution_status"] = "infrastructure-failure"
        record["outcome_status"] = "infrastructure-failure"
        record["outcome_reason"] = str(error)
    finally:
        if not actor_finished:
            record["duration_seconds"] = time.perf_counter() - start
        if evidence_start is not None:
            record["evidence_collection_seconds"] = time.perf_counter() - evidence_start
        record["total_duration_seconds"] = time.perf_counter() - start

    return record


def compare_runs(scripted, model_driven):
    """Compare two run records without converting missing evidence to success."""
    differences = [
        field for field in _COMPARISON_FIELDS
        if scripted.get(field) != model_driven.get(field)
    ]
    if scripted.get("mode") != "scripted" or model_driven.get("mode") != "model-driven":
        differences.append("mode")
    missing = sorted({
        field for run in (scripted, model_driven)
        for field in _REQUIRED_METADATA
        if run.get(field) is None or run.get(field) == "" or run.get(field) == []
    })
    statuses = (scripted.get("execution_status"), model_driven.get("execution_status"))
    if "infrastructure-failure" in statuses:
        status = "infrastructure-failure"
    elif "incomplete" in statuses:
        status = "incomplete"
    elif differences:
        status = "not-comparable"
    elif missing:
        status = "inconclusive"
    elif any(run.get("outcome_status") == "inconclusive" for run in (scripted, model_driven)):
        status = "inconclusive"
    elif (
        scripted.get("adapter_status") != "configured"
        or model_driven.get("adapter_status") != "configured"
        or scripted.get("evidence_adapter_status") != "configured"
        or model_driven.get("evidence_adapter_status") != "configured"
        or model_driven.get("model_runtime_status") != "configured"
    ):
        status = "inconclusive"
    elif any(run.get("outcome_status") == "fail" for run in (scripted, model_driven)):
        status = "fail"
    elif all(run.get("outcome_status") == "pass" for run in (scripted, model_driven)):
        status = "pass"
    else:
        status = "inconclusive"

    execution_differences = [
        {
            "field": field,
            "scripted": scripted.get(field),
            "model_driven": model_driven.get(field),
        }
        for field in ("execution_conditions", "model")
        if scripted.get(field) != model_driven.get(field)
    ]
    limitations = []
    for run in (scripted, model_driven):
        if run.get("adapter_status") != "configured":
            limitation = "Product runtime adapter is not configured or verified"
            if limitation not in limitations:
                limitations.append(limitation)
    if model_driven.get("model_runtime_status") != "configured":
        limitations.append("No model/runtime adapter is configured")
    if any(run.get("evidence_adapter_status") != "configured" for run in (scripted, model_driven)):
        limitations.append("No independently protected evidence adapter is configured")
    model_info = model_driven.get("model") or {}
    if not model_info.get("identity_verified", False):
        limitations.append("Provider-served model identity is unknown or unverified")
    if any(run.get("expectations_status") == "draft-unapproved" for run in (scripted, model_driven)):
        limitations.append("MATCH contract expectations remain unapproved drafts")

    return {
        "status": status,
        "comparable": status in ("pass", "fail"),
        "differences": differences,
        "missing_preconditions": missing,
        "execution_differences": execution_differences,
        "limitations": limitations,
        "runs": {"scripted": scripted, "model-driven": model_driven},
    }
