"""Judge preserved campaign evidence with the scenario oracle (#84).

The campaign job performs the journeys and preserves observations; it never judges them. This step runs afterwards,
at the workflow's commit, and feeds those observations to ``oracle.run_matched_journey`` and ``oracle.compare_runs``
against the approved contracts. Its output is content-free: statuses, check ids, hashes and references only.
"""

import hashlib
import json
from pathlib import Path

from oracle import InfrastructureFailure, JourneyIncomplete, compare_runs, contract_hash, run_matched_journey

__all__ = ["evaluate"]

REPOSITORY_ROOT = Path(__file__).resolve().parents[2]
OBSERVATION_FORMAT = "campaign-oracle-observations/v1"
# Observations are read through the product's own read-only routes by mock identities that anyone holding the
# environment's access key can impersonate. Preserving them in a protected store does not make them independent.
EVIDENCE_ADAPTER_STATUS = "not-independently-protected"
LIMITATIONS = [
    "Journeys used the product's HTTP portal routes and supplier gateway, not a browser",
    "Observers are mock read-only identities of the same application; they are impersonable and not independently protected",
    "Run records are replayed from preserved evidence; the oracle did not witness the journey",
    "One repetition per mode; no statistical significance or production reliability is claimed",
]


def _load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _contract(contract_id, contracts_root):
    if not contract_id.replace("-", "").isalnum():
        raise ValueError(f"Invalid contract id {contract_id!r}")
    contract_path = contracts_root / "contracts" / f"{contract_id}.json"
    if not contract_path.exists():
        return None, None
    approval_path = contracts_root / "approvals" / f"{contract_id}.json"
    return _load(contract_path), (_load(approval_path) if approval_path.exists() else None)


def _replay(contract, approval, record, observations):
    """Build the oracle's run record from one preserved campaign run."""
    mode = record["mode"]
    observed = {
        (item["surface"], item["evidence"]): item["value"]
        for item in observations.get("observations", [])
        if item.get("available") and "value" in item
    }
    source = (record["evidence"].get("oracle_observations") or {}).get("reference")
    references = {
        check["id"]: f"{source}#{check['surface']}/{check['evidence']}"
        for check in contract["checks"]
        if source and (check["surface"], check["evidence"]) in observed
    }

    def actor(_surface, *_task):
        if record["status"] == "infrastructure-failure":
            raise InfrastructureFailure(record.get("reason") or "The campaign run failed for infrastructure reasons")
        if record["status"] != "completed":
            raise JourneyIncomplete(record.get("reason") or "The campaign journey did not complete")

    operations = [action["operation"] for stage in record["stages"] for action in stage["actions"]]
    journey = ({"steps": operations} if mode == "scripted"
               else {"persona": "preserved in the protected actor transcript", "goal": "preserved in the protected actor transcript"})
    model = record.get("model")
    result = run_matched_journey(
        contract, mode=mode, journey=journey, actor=actor, approval=approval,
        observe=lambda surface, evidence: observed.get((surface, evidence)),
        pair_checks=observations.get("pair_checks") or record.get("pair_checks") or [],
        metadata={
            "environment_profile": record["environment_profile"],
            "application_version": record["application_version"],
            "policy_version": record["policy_version"],
            "input_profile": record["input_profile"],
            "evidence_requirements": [check["id"] for check in contract["checks"]],
            "execution_conditions": {
                "actor": "scripted-http-actor" if mode == "scripted" else "model-driven-http-actor",
                "surface": record["surface"], "browser": record["browser"],
                "replayed_from_preserved_evidence": True,
                **({"model_settings": (model or {}).get("settings")} if mode == "model-driven" else {}),
            },
            "adapter_status": "configured",
            "evidence_adapter_status": EVIDENCE_ADAPTER_STATUS,
            "model_runtime_status": record.get("model_runtime_status", "not-applicable" if mode == "scripted" else "not-configured"),
            **({"model": {"provider": model["provider"], "name": model["name"], "version": model["version"],
                          "served_name": model.get("served_name"), "settings": model.get("settings"),
                          "identity_verified": False}} if model else {}),
            "evidence_references": references,
            "cost": {key: record["cost"].get(key) for key in ("currency", "amount", "input_tokens", "output_tokens", "compute_seconds")},
        },
    )
    # The oracle timed the replay, not the journey. Keep both, and report the journey's own measurement.
    result["oracle_replay_seconds"] = result["duration_seconds"]
    result["duration_seconds"] = record.get("duration_seconds")
    result["total_duration_seconds"] = record.get("duration_seconds")
    result["repetitions"] = record.get("repetitions", 1)
    result["uncertainty"] = record.get("uncertainty")
    result["campaign"] = {"campaign_id": record["campaign_id"], "scenario_id": record["scenario_id"], "workspace": record["workspace"]}
    return result


def _pair_observer(directory, contract):
    try:
        from matched_journeys.journeys import pair_observer
    except ImportError:
        return None
    return pair_observer(directory, contract)


def _integrity(run_dir, summary_run):
    """Evidence files must match the hashes the campaign recorded when it preserved them."""
    problems = []
    for name, file in (("oracle_observations", "oracle-observations.json"), ("observations", "observations.json")):
        expected = ((summary_run or {}).get("evidence", {}).get(name) or {}).get("sha256")
        path = run_dir / file
        if expected and (not path.exists() or _sha256(path) != expected):
            problems.append(f"{file} does not match the hash recorded by the campaign")
    return problems


def evaluate(evidence_dir, output_dir, *, contracts_root=None):
    """Judge every campaign under evidence_dir; write oracle run records and content-free results to output_dir."""
    evidence_dir, output_dir = Path(evidence_dir), Path(output_dir)
    contracts_root = Path(contracts_root) if contracts_root else REPOSITORY_ROOT / "oracle"
    output_dir.mkdir(parents=True, exist_ok=True)
    results, visible, unjudged = [], [], []
    campaigns = sorted((evidence_dir / "campaigns").glob("*/summary.json")) if (evidence_dir / "campaigns").exists() else []
    for summary_path in campaigns:
        summary = _load(summary_path)
        campaign_dir = summary_path.parent
        # Declared control runs are extra runs with a fault applied by the campaign runner. This step never judges them.
        for control in summary.get("controls") or []:
            unjudged.append({"campaign_id": summary["campaign_id"], "campaign_profile": summary.get("campaign_profile"),
                             "campaign_scenario": control.get("scenario_id"), "control": control.get("control"),
                             "journey_status": control.get("status"),
                             "reason": "A declared control run performed by the campaign runner; not an ordinary run and not judged here"})
        by_scenario = {}
        for summary_run in summary["runs"]:
            run_dir = campaign_dir / "tenders" / summary_run["scenario_id"] / summary_run["mode"]
            record = _load(run_dir / "run-record.json")
            by_scenario.setdefault(record["scenario_id"], {})[record["mode"]] = (record, run_dir, summary_run)
        for scenario_id, modes in sorted(by_scenario.items()):
            any_record = next(iter(modes.values()))[0]
            contract_id = any_record.get("contract_id")
            base = {"campaign_id": summary["campaign_id"], "campaign_profile": summary.get("campaign_profile"),
                    "campaign_scenario": scenario_id}
            if not contract_id:
                unjudged.append({**base, "reason": "No approved contract is bound to this scenario; its lifecycle facts are "
                                 "campaign observations, not oracle judgments",
                                 "runs": {mode: {"journey_status": record["status"], "lifecycle_facts": record.get("lifecycle_facts")}
                                          for mode, (record, _dir, _summary) in sorted(modes.items())}})
                continue
            contract, approval = _contract(contract_id, contracts_root)
            if contract is None:
                unjudged.append({**base, "contract_id": contract_id, "reason": "The bound contract does not exist at this commit"})
                continue
            oracle_records = {}
            for mode, (record, run_dir, summary_run) in sorted(modes.items()):
                problems = _integrity(run_dir, summary_run)
                observations_path = run_dir / "oracle-observations.json"
                observations = _load(observations_path) if observations_path.exists() and not problems else {}
                if observations and (observations.get("format") != OBSERVATION_FORMAT or observations.get("contract_id") != contract_id):
                    problems.append("oracle-observations.json has an unexpected format or contract")
                    observations = {}
                oracle_record = _replay(contract, approval, record, observations)
                if problems:
                    oracle_record["evidence_integrity_problems"] = problems
                    oracle_record["outcome_status"] = "inconclusive"
                    oracle_record["outcome_reason"] = "; ".join(problems)
                oracle_records[mode] = oracle_record
                mode_dir = output_dir / summary["campaign_id"] / scenario_id / mode
                mode_dir.mkdir(parents=True, exist_ok=True)
                (mode_dir / "run-record.json").write_text(json.dumps(oracle_record, indent=2, sort_keys=True), encoding="utf-8")
                entry = {**base, "kind": "run", "scenario_id": contract_id, "contract_sha256": oracle_record["contract_sha256"],
                         "journey_type": mode, "status": oracle_record["outcome_status"], "reason": oracle_record.get("outcome_reason"),
                         "execution_status": oracle_record["execution_status"], "coverage": oracle_record["coverage"],
                         "expectations_status": oracle_record["expectations_status"],
                         "checks": [{key: check.get(key) for key in ("id", "severity", "status", "reason")}
                                    for check in oracle_record["deterministic"] + oracle_record["qualitative"]]}
                results.append(entry)
                visible.append(entry)
            pair = {**base, "kind": "matched-pair", "scenario_id": contract_id, "contract_sha256": contract_hash(contract),
                    "journey_type": "matched-pair"}
            if set(oracle_records) == {"scripted", "model-driven"}:
                pair_dir = output_dir / summary["campaign_id"] / scenario_id
                comparison = compare_runs(oracle_records["scripted"], oracle_records["model-driven"],
                                          observe_pair=_pair_observer(pair_dir, contract) if oracle_records["scripted"]["pair_checks"] else None)
                (pair_dir / "comparison.json").write_text(json.dumps(comparison, indent=2, sort_keys=True), encoding="utf-8")
                pair.update({"status": comparison["status"], "comparable": comparison["comparable"],
                             "differences": comparison["differences"], "missing_preconditions": comparison["missing_preconditions"],
                             "pair_status": comparison["pair_status"], "limitations": comparison["limitations"],
                             "run_outcomes": {mode: oracle_records[mode]["outcome_status"] for mode in sorted(oracle_records)}})
            else:
                pair.update({"status": "incomplete", "reason": f"Only {sorted(oracle_records)} ran; a matched pair needs both modes"})
            results.append(pair)
            visible.append(pair)
    counts = {}
    for entry in results:
        counts[entry["status"]] = counts.get(entry["status"], 0) + 1
    report = {
        "synthetic_only": True, "content_free": True,
        "campaigns": [_load(path)["campaign_id"] for path in campaigns],
        "campaign_profiles": sorted({str(_load(path).get("campaign_profile")) for path in campaigns}),
        "evidence_found": bool(campaigns),
        "evidence_adapter_status": EVIDENCE_ADAPTER_STATUS,
        "limitations": LIMITATIONS,
        "not_a_qualification": "Results are advisory. A matched pair cannot pass while observers are not independently protected.",
        "status_counts": counts, "results": results, "unjudged": unjudged,
    }
    (output_dir / "campaign-oracle-result.json").write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    (output_dir / "visible-results.json").write_text(json.dumps(visible, indent=2, sort_keys=True), encoding="utf-8")
    return report
