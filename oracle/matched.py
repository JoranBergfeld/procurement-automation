"""Run metadata and comparison for matched synthetic journeys."""

from copy import deepcopy
from datetime import datetime, timezone
import time
import uuid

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
    pair_checks=(),
    judge=None,
    models_under_test=(),
):
    """Run one journey; only the observer supplies evidence for its outcome.

    ``pair_checks`` names contract checks that can only be observed for the
    scripted/model-driven pair. They are never sent to ``observe`` and must be
    judged by ``compare_runs(..., observe_pair=...)``.
    """
    if mode not in ("scripted", "model-driven"):
        raise ValueError("mode must be scripted or model-driven")
    _validate_contract(contract)
    if approval is not None:
        _check_approval(contract, approval)
    if isinstance(pair_checks, str):
        raise ValueError("pair_checks must be a collection of check ids")
    pair_checks = sorted(set(pair_checks))
    unknown = set(pair_checks) - {check["id"] for check in contract["checks"]}
    if unknown:
        raise ValueError(f"Unknown pair check ids: {sorted(unknown)}")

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
    run_checks = [check for check in contract["checks"] if check["id"] not in pair_checks]
    record = {
        "run_id": str(uuid.uuid4()),
        "mode": mode,
        "pair_checks": pair_checks,
        "pair_check_definitions": [
            deepcopy(check) for check in contract["checks"] if check["id"] in pair_checks
        ],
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
            {**contract, "checks": run_checks},
            lambda surface, evidence: observed.get((surface, evidence)),
            judge,
            [(record["model"] or {}).get("name"), *models_under_test],
        )
        record["deterministic"] = judged["deterministic"]
        record["qualitative"] = judged["qualitative"]
        covered = sum(
            observed.get((check["surface"], check["evidence"])) is not None
            for check in run_checks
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
                "scope": "pair" if check["id"] in pair_checks else "run",
                "surface": check["surface"],
                "evidence": check["evidence"],
                "available": (
                    check["id"] not in pair_checks
                    and observed.get((check["surface"], check["evidence"])) is not None
                ),
                "reference": (
                    None if check["id"] in pair_checks else references.get(check["id"])
                ),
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
        record_evidence()
        for check in run_checks:
            key = (check["surface"], check["evidence"])
            if key not in observed:
                observed[key] = observe(*key)
            record_evidence()
        if approval is None:
            record["outcome_status"] = "inconclusive"
            record["outcome_reason"] = "Contract expectations are unapproved drafts"
        elif pair_checks and record["exploratory_assessment"] == "pass":
            record["outcome_status"] = "pending-pair-checks"
            record["outcome_reason"] = "Pair-level checks must be judged by compare_runs"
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


_PAIR_IDENTITY_FIELDS = (
    "scenario_id",
    "contract_sha256",
    "scripted_run_id",
    "model_driven_run_id",
)


def _judge_pair(scripted, model_driven, observe_pair, differences):
    """Judge pair-level checks; anything unverifiable stays inconclusive."""
    definitions = deepcopy(scripted.get("pair_check_definitions") or [])
    pair = {
        "scenario_id": scripted.get("scenario_id"),
        "contract_sha256": scripted.get("contract_sha256"),
        "scripted_run_id": scripted.get("run_id"),
        "model_driven_run_id": model_driven.get("run_id"),
    }
    if not definitions:
        return {"pair": pair, "checks": [], "evidence": [], "status": "not-applicable"}

    blocked = None
    if "pair_checks" in differences:
        blocked = "Runs declare different pair-level checks"
    elif differences or (
        scripted.get("mode") != "scripted"
        or model_driven.get("mode") != "model-driven"
        or scripted.get("scenario_id") != model_driven.get("scenario_id")
        or scripted.get("contract_sha256") != model_driven.get("contract_sha256")
    ):
        blocked = "Runs are not a matched pair for this contract"
    elif not all(pair[field] for field in _PAIR_IDENTITY_FIELDS):
        blocked = "Run records lack oracle-issued pair identity"
    elif any(run.get("execution_status") != "completed" for run in (scripted, model_driven)):
        blocked = "Both runs must complete before pair observation"
    elif observe_pair is None:
        blocked = "No pair-level observer configured"

    observations = {}
    infrastructure_error = None
    if blocked is None:
        for check in definitions:
            key = (check["surface"], check["evidence"])
            if key in observations:
                continue
            try:
                raw = observe_pair(check["surface"], check["evidence"], deepcopy(pair))
            except InfrastructureFailure as error:
                infrastructure_error = str(error)
                break
            if raw is None:
                observations[key] = ("not-observed", None, None)
            elif not isinstance(raw, dict) or not isinstance(raw.get("pair"), dict):
                observations[key] = ("missing", None, None)
            elif any(raw["pair"].get(field) != pair[field] for field in _PAIR_IDENTITY_FIELDS):
                observations[key] = ("mismatched", None, None)
            else:
                observations[key] = ("matched", raw.get("value"), raw.get("reference"))

    judged = _judge(
        {"id": pair["scenario_id"] or "unknown", "checks": definitions},
        lambda surface, evidence: (
            observations.get((surface, evidence), ("not-observed", None, None))[1]
        ),
    )
    reasons = {
        "missing": "Pair observation lacks pair provenance",
        "mismatched": "Pair observation provenance does not match this pair",
    }
    checks = []
    evidence = []
    for entry in judged["deterministic"] + judged["qualitative"]:
        provenance, value, reference = observations.get(
            (entry["surface"], entry["evidence"]), ("not-observed", None, None)
        )
        if blocked is not None:
            entry = {**entry, "status": "inconclusive", "reason": blocked}
        elif infrastructure_error is not None and provenance == "not-observed":
            entry = {**entry, "status": "inconclusive", "reason": infrastructure_error}
        elif provenance in reasons:
            entry = {**entry, "status": "inconclusive", "reason": reasons[provenance]}
        checks.append(entry)
        evidence.append({
            "check_id": entry["id"],
            "surface": entry["surface"],
            "evidence": entry["evidence"],
            "available": provenance == "matched" and value is not None,
            "provenance": provenance,
            "reference": reference if provenance == "matched" else None,
        })

    statuses = [entry["status"] for entry in checks]
    if infrastructure_error is not None:
        status = "infrastructure-failure"
    elif "fail" in statuses:
        status = "fail"
    elif "inconclusive" in statuses:
        status = "inconclusive"
    else:
        status = "pass"
    result = {"pair": pair, "checks": checks, "evidence": evidence, "status": status}
    if blocked is not None or infrastructure_error is not None:
        result["reason"] = blocked or infrastructure_error
    return result


def compare_runs(scripted, model_driven, *, observe_pair=None):
    """Compare two run records without converting missing evidence to success.

    ``observe_pair(surface, evidence, pair)`` reads pair-level evidence. It
    receives the oracle-issued pair identity and must return
    ``{"value": ..., "pair": <that identity>, "reference": ...}`` or ``None``.
    """
    differences = [
        field for field in _COMPARISON_FIELDS
        if scripted.get(field) != model_driven.get(field)
    ]
    if scripted.get("mode") != "scripted" or model_driven.get("mode") != "model-driven":
        differences.append("mode")
    if (
        (scripted.get("pair_checks") or []) != (model_driven.get("pair_checks") or [])
        or (scripted.get("pair_check_definitions") or [])
        != (model_driven.get("pair_check_definitions") or [])
    ):
        differences.append("pair_checks")
    missing = sorted({
        field for run in (scripted, model_driven)
        for field in _REQUIRED_METADATA
        if run.get(field) is None or run.get(field) == "" or run.get(field) == []
    })
    pair_result = _judge_pair(scripted, model_driven, observe_pair, differences)
    pair_status = pair_result["status"]
    run_outcomes = [run.get("outcome_status") for run in (scripted, model_driven)]
    statuses = (scripted.get("execution_status"), model_driven.get("execution_status"))
    if "infrastructure-failure" in statuses or pair_status == "infrastructure-failure":
        status = "infrastructure-failure"
    elif "incomplete" in statuses:
        status = "incomplete"
    elif differences:
        status = "not-comparable"
    elif missing:
        status = "inconclusive"
    elif "inconclusive" in run_outcomes or pair_status == "inconclusive":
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
    elif pair_status == "fail":
        status = "fail"
    elif all(
        outcome == "pass"
        or (outcome == "pending-pair-checks" and pair_status == "pass")
        for outcome in run_outcomes
    ):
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
    if pair_status != "not-applicable":
        limitations.append(
            "Pair-level provenance is echoed by the observer adapter, not "
            "cryptographically verified or independently protected"
        )

    return {
        "status": status,
        "comparable": status in ("pass", "fail"),
        "differences": differences,
        "missing_preconditions": missing,
        "execution_differences": execution_differences,
        "limitations": limitations,
        "pair": pair_result["pair"],
        "pair_status": pair_status,
        "pair_reason": pair_result.get("reason"),
        "pair_checks": pair_result["checks"],
        "pair_evidence": pair_result["evidence"],
        "runs": {"scripted": scripted, "model-driven": model_driven},
    }
