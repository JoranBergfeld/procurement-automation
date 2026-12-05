"""Judge preserved campaign evidence with the existing oracle runners.

The campaign runner performs journeys and preserves, per scenario and mode, a
run record and the read-only observations (``campaign-oracle-observations/v1``).
This module replays those records through ``run_matched_journey`` and
``compare_runs`` against the approved public contracts. It performs no journey
and reads no expectation from the campaign side. A completed process is not a
pass: read the report.
"""

import argparse
import hashlib
import json
from pathlib import Path
import sys

from . import InfrastructureFailure, JourneyIncomplete, QUALITATIVE_LABEL, contract_hash
from .matched import compare_runs, run_matched_journey

FORMAT = "campaign-oracle-observations/v1"
MODES = ("scripted", "model-driven")


def load_approved_contracts(contracts_dir, approvals_dir):
    """Public contracts by id, each with the approval record for its exact current hash."""
    approvals = {path.stem.upper(): path for path in Path(approvals_dir).glob("*.json")}
    contracts = {}
    for path in sorted(Path(contracts_dir).glob("*.json")):
        try:
            contract = json.loads(path.read_text(encoding="utf-8"))
            approval = json.loads(approvals[str(contract["id"]).upper()].read_text(encoding="utf-8"))
        except (KeyError, ValueError, OSError):
            continue
        if str(approval.get("approver") or "").strip() and approval.get("contract_sha256") == contract_hash(contract):
            contracts[contract["id"]] = (contract, approval)
    return contracts


def _replay(directory, contract, approval, judge, models_under_test):
    """Turn one preserved run into an oracle run record."""
    record = json.loads((directory / "run-record.json").read_text(encoding="utf-8"))
    mode = record["mode"]
    problem, observations, digest = None, [], None
    try:
        raw = (directory / "oracle-observations.json").read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        recorded = ((record.get("evidence") or {}).get("oracle_observations") or {}).get("sha256")
        document = json.loads(raw.decode("utf-8"))
        if recorded != digest:
            problem = "Observations file does not match the hash in the run record"
        elif document.get("format") != FORMAT or document.get("contract_id") != contract["id"] or document.get("mode") != mode \
                or not isinstance(document.get("observations"), list):
            problem = "Observations file is not a campaign-oracle-observations/v1 document for this run"
        else:
            observations = document["observations"]
    except (OSError, ValueError):
        problem = "Observations file is missing or unreadable"

    def actor(*_):
        if problem:
            raise InfrastructureFailure(problem)
        if record.get("status") == "infrastructure-failure":
            raise InfrastructureFailure(record.get("reason") or "Campaign run reported an infrastructure failure")
        if record.get("status") != "completed":
            raise JourneyIncomplete(record.get("reason") or "Campaign run did not complete")

    def observe(surface, evidence):
        values = [item.get("value") for item in observations if isinstance(item, dict) and item.get("surface") == surface
                  and item.get("evidence") == evidence and item.get("available") is True]
        if not values or any(json.dumps(value, sort_keys=True) != json.dumps(values[0], sort_keys=True) for value in values):
            return None
        return values[0]

    model, cost = record.get("model"), record.get("cost") or {}
    reference = f"{directory.as_posix()}/oracle-observations.json#sha256={digest}"
    metadata = {
        "environment_profile": record.get("environment_profile"), "application_version": record.get("application_version"),
        "policy_version": record.get("policy_version") or "not-recorded", "input_profile": record.get("input_profile"),
        "evidence_requirements": sorted(f"{check['surface']}:{check['evidence']}" for check in contract["checks"]),
        "execution_conditions": {"campaign_id": record.get("campaign_id"), "release": record.get("release")},
        "adapter_status": "configured", "evidence_adapter_status": "configured",
        "model_runtime_status": record.get("model_runtime_status") or (
            "not-applicable" if mode == "scripted" else "configured" if model else "not-configured"),
        "evidence_references": {check["id"]: reference for check in contract["checks"]},
        "cost": {key: cost.get(key) for key in ("currency", "amount", "input_tokens", "output_tokens", "compute_seconds")},
    }
    if mode == "model-driven":
        metadata["model"] = {"provider": (model or {}).get("provider", "unknown"), "name": (model or {}).get("name", "unknown"),
                             "version": (model or {}).get("version", "unknown"), "served_name": (model or {}).get("served_name"),
                             "identity_verified": False}
    journey = {"steps": []} if mode == "scripted" else {"persona": "recorded by the campaign runner", "goal": "recorded by the campaign runner"}
    result = run_matched_journey(contract, mode=mode, journey=journey, actor=actor, observe=observe, metadata=metadata,
                                 approval=approval, pair_checks=record.get("pair_checks") or (), judge=judge,
                                 models_under_test=models_under_test)
    # The journey ran in the campaign, not here: keep its measured duration and say where the record came from.
    result.update(duration_seconds=record.get("duration_seconds"), total_duration_seconds=record.get("duration_seconds"),
                  campaign_profile=record.get("campaign_profile"),
                  journey_source="campaign-run-record", campaign_scenario_id=record.get("scenario_id"),
                  campaign_run_status=record.get("status"))
    return result


def _settled(outcome):
    return outcome if outcome in ("pass", "fail") else "inconclusive"


def _combine(runs, comparison):
    """One verdict per contract: a failure in either mode fails; a model actor that did not finish does not."""
    outcomes = {mode: run["outcome_status"] for mode, run in runs.items()}
    if "fail" in outcomes.values() or (comparison or {}).get("pair_status") == "fail":
        return "fail"
    scripted, model = runs.get("scripted"), runs.get("model-driven")
    if scripted is None:
        return "inconclusive"
    if scripted["pair_checks"]:
        if (comparison or {}).get("pair_status") != "pass" or outcomes["scripted"] != "pending-pair-checks":
            return "inconclusive"
        verdict = "pass"
    else:
        verdict = _settled(outcomes["scripted"])
    if model is not None and model["execution_status"] == "completed" and \
            outcomes["model-driven"] not in ("pass", "pending-pair-checks"):
        return "inconclusive"
    return verdict


def evaluate_campaign(evidence_dir, campaign_id, *, contracts_dir, approvals_dir, profiles, judge=None, models_under_test=()):
    """Return ``(visible_results, report)`` for one campaign's preserved evidence."""
    contracts = load_approved_contracts(contracts_dir, approvals_dir)
    tenders = Path(evidence_dir) / "campaigns" / campaign_id / "tenders"
    grouped, not_judged, profile_of = {}, {}, {}
    for directory in sorted(path for path in tenders.glob("*/*") if (path / "run-record.json").exists()):
        try:
            record = json.loads((directory / "run-record.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        contract_id, mode = record.get("contract_id"), record.get("mode")
        profile, environment = record.get("campaign_profile"), record.get("environment_profile")
        if not contract_id or mode not in MODES:
            continue
        declared = (profiles.get("campaign_profiles") or {}).get(profile) or {}
        profile_class = declared.get(environment, declared.get("*"))
        if contract_id not in contracts:
            reason = "contract is unknown or has no approval for its exact current hash"
        elif profile_class is None:
            reason = f"campaign profile '{profile}' in environment '{environment}' is not declared in oracle/profiles.json"
        else:
            reason = ((profiles.get("profiles") or {}).get(profile_class) or {}).get("not_judged", {}).get(contract_id)
        if reason:
            not_judged[(contract_id, profile, environment, reason)] = {
                "contract_id": contract_id, "campaign_profile": profile, "environment_profile": environment, "reason": reason}
            continue
        profile_of[directory] = profile
        grouped.setdefault(contract_id, {})[mode] = directory

    visible, runs, comparisons = [], [], []
    for contract_id in sorted(grouped):
        contract, approval = contracts[contract_id]
        replayed = {mode: _replay(grouped[contract_id][mode], contract, approval, judge, models_under_test)
                    for mode in MODES if mode in grouped[contract_id]}
        comparison = None
        if len(replayed) == 2:
            comparison = {"scenario_id": contract_id, **compare_runs(replayed["scripted"], replayed["model-driven"])}
            comparisons.append(comparison)
        runs.extend(replayed.values())
        decisive = next((run for run in replayed.values() if run["outcome_status"] == "fail"),
                        replayed.get("scripted") or next(iter(replayed.values())))
        visible.append({
            "scenario_id": contract_id, "contract_sha256": contract_hash(contract), "status": _combine(replayed, comparison),
            "modes": {mode: run["outcome_status"] for mode, run in replayed.items()},
            "campaign_profile": profile_of[next(iter(grouped[contract_id].values()))],
            "environment_profile": decisive["environment_profile"], "deterministic": decisive["deterministic"],
        })
    summary = {"contracts": len(visible), **{status: sum(1 for item in visible if item["status"] == status)
                                              for status in ("pass", "fail", "inconclusive")},
               "not_judged": len({key[0] for key in not_judged})}
    report = {"campaign": campaign_id, "summary": summary, "results": visible, "runs": runs, "comparisons": comparisons,
              "not_judged": sorted(not_judged.values(), key=lambda item: (item["contract_id"], item["reason"])),
              "qualitative_label": QUALITATIVE_LABEL,
              "note": "One verdict per contract. Not-judged contracts are never counted. Advisory; not a qualification decision."}
    return visible, report


def main(argv=None):
    root = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(prog="python -m oracle.campaign", description=__doc__)
    parser.add_argument("--evidence-dir", required=True, help="directory containing campaigns/<campaign>/tenders/...")
    parser.add_argument("--campaign", required=True)
    parser.add_argument("--contracts-dir", default=str(root / "contracts"))
    parser.add_argument("--approvals-dir", default=str(root / "approvals"))
    parser.add_argument("--profiles", default=str(root / "profiles.json"))
    parser.add_argument("--model-under-test", action="append", default=[],
                        help="model name used by a product agent; the judge must be a different model")
    parser.add_argument("--out", required=True, help="visible-results.json")
    parser.add_argument("--report", required=True)
    args = parser.parse_args(argv)
    from .judge import judge_from_environment
    visible, report = evaluate_campaign(
        args.evidence_dir, args.campaign, contracts_dir=args.contracts_dir, approvals_dir=args.approvals_dir,
        profiles=json.loads(Path(args.profiles).read_text(encoding="utf-8")),
        judge=judge_from_environment(), models_under_test=args.model_under_test)
    Path(args.out).write_text(json.dumps(visible, indent=1, ensure_ascii=False), encoding="utf-8")
    Path(args.report).write_text(json.dumps(report, indent=1, ensure_ascii=False), encoding="utf-8")
    print("campaign oracle step: " + ", ".join(f"{key}={value}" for key, value in report["summary"].items()))
    return 0


if __name__ == "__main__":
    sys.exit(main())
