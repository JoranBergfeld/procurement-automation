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
    """Turn one preserved run into an oracle run record; also return what was read, for pair-level observation."""
    record_bytes = (directory / "run-record.json").read_bytes()
    record = json.loads(record_bytes.decode("utf-8"))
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
        "policy_version": record.get("policy_version"), "input_profile": record.get("input_profile"),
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
    # How each check's observation was derived, as the campaign declared it: a product field, or a state projection.
    derivation = {"projection": [], "field": [], "undeclared": []}
    for check in sorted(contract["checks"], key=lambda item: item["id"]):
        if check["id"] in (record.get("pair_checks") or []):
            continue
        declared = {item.get("derivation") for item in observations if isinstance(item, dict)
                    and item.get("surface") == check["surface"] and item.get("evidence") == check["evidence"]}
        derivation["projection" if "projection" in declared else "field" if declared == {"field"} else "undeclared"].append(check["id"])
    result["evidence_derivation"] = derivation
    source = {"record": record, "observations": observations,
              "reference": f"{directory.as_posix()}/run-record.json#sha256={hashlib.sha256(record_bytes).hexdigest()}"}
    return result, source


def _text(value):
    return isinstance(value, str) and bool(value.strip())


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _claims(value):
    """Truthy fields whose names assert statistical significance or production reliability."""
    if isinstance(value, dict):
        return any((("significan" in key.lower() or "production_reliab" in key.lower()) and bool(item)) or _claims(item)
                   for key, item in value.items())
    if isinstance(value, list):
        return any(_claims(item) for item in value)
    return False


def _shared_preconditions(contract, sources, pair):
    """MATCH-001: do the two preserved run records tie both modes to one contract, intent and set of evidence?"""
    scripted, model = sources["scripted"]["record"], sources["model-driven"]["record"]
    requirements = [sorted({(str(item.get("surface")), str(item.get("evidence"))) for item in sources[mode]["observations"]
                            if isinstance(item, dict)}) for mode in MODES]
    return {
        "modes_labelled": scripted.get("mode") == "scripted" and model.get("mode") == "model-driven",
        "same_contract": scripted.get("contract_id") == model.get("contract_id") == contract["id"] and _text(pair.get("contract_sha256")),
        "same_scenario_intent": _text(scripted.get("scenario_intent_sha256"))
        and scripted.get("scenario_intent_sha256") == model.get("scenario_intent_sha256"),
        "same_evidence_requirements": bool(requirements[0]) and requirements[0] == requirements[1],
        "environment_profile_recorded": all(_text(record.get("environment_profile")) for record in (scripted, model)),
        "application_version_recorded": all(_text(record.get("application_version")) for record in (scripted, model)),
        "policy_version_recorded": all(_text(record.get("policy_version")) for record in (scripted, model)),
    }


def _mode_specific_measurements(contract, sources, pair):
    """MATCH-001: does each preserved run record keep its own outcome, duration, cost, model identity and uncertainty?"""
    scripted, model = sources["scripted"]["record"], sources["model-driven"]["record"]
    identity = model.get("model") if isinstance(model.get("model"), dict) else {}
    both = (scripted, model)
    return {
        "outcome_per_mode": all(_text(record.get("status")) for record in both),
        "duration_per_mode": all(_number(record.get("duration_seconds")) for record in both),
        "cost_per_mode": all(isinstance(record.get("cost"), dict) and _number(record["cost"].get("compute_seconds")) for record in both),
        "input_profile_per_mode": all(_text(record.get("input_profile")) for record in both),
        "model_identity_and_version": _text(identity.get("name")) and _text(identity.get("version")),
        "model_settings": isinstance(identity.get("settings"), dict) and bool(identity.get("settings")),
        "served_identity_marked": isinstance(identity.get("identity_verified"), bool),
        "scripted_run_has_no_model": scripted.get("model") is None,
        "uncertainty_and_repetitions": all(_text(record.get("uncertainty")) and isinstance(record.get("repetitions"), int)
                                           and record["repetitions"] >= 1 for record in both),
        "no_significance_or_reliability_claim": not any(_claims(record) for record in both),
    }


# Pair-level checks the oracle can observe itself, from the two preserved campaign run records.
PAIR_OBSERVERS = {
    ("MATCH-001", "shared-comparison-preconditions"): _shared_preconditions,
    ("MATCH-001", "mode-specific-measurements"): _mode_specific_measurements,
}

# Checks that ask how the comparison classifies controlled pairs (MATCH-002). Each check reads the comparison of one
# control; ``None`` means the check needs every control. A control is a pair of preserved runs and never a verdict.
CONTROL_CHECKS = {
    "MATCH-002": {
        "incompatible-pair-not-comparable": "incompatible-pair",
        "missing-evidence-inconclusive": "missing-evidence",
        "incomplete-journey-distinguished": "incomplete-journey",
        "infrastructure-failure-distinguished": "infrastructure-failure",
        "invalid-pair-never-passes": None,
    },
}
# Controls the oracle composes itself from two ordinary preserved runs: here, runs of two different contracts.
COMPOSED_CONTROLS = {"MATCH-002": {"incompatible-pair": {"scripted": "MATCH-001", "model-driven": "MATCH-002"}}}
# Controls the campaign runner performs: an extra run of one contract's scenario with a declared fault, kept under
# ``controls/``. The runner states only the fault it applied; which condition that is evidence of is fixed here.
PERFORMED_CONTROLS = {
    "MATCH-002": {"contract": "MATCH-001", "faults": {
        "withhold-observations": "missing-evidence",
        "stop-after-first-stage": "incomplete-journey",
        "model-endpoint-unavailable": "infrastructure-failure",
    }},
}


def _control_shows_its_condition(condition, runs, control_mode):
    """Whether the preserved runs really exhibit the condition; never reads an expectation."""
    statuses = {mode: run["campaign_run_status"] for mode, run in runs.items()}
    if condition == "incompatible-pair":
        return all(status == "completed" for status in statuses.values()), "both composed runs must have completed"
    if condition == "missing-evidence":
        unavailable = any(not item["available"] for item in runs[control_mode]["independent_evidence"] if item["scope"] == "run")
        failed = any(run["outcome_status"] == "fail" for run in runs.values())
        return all(status == "completed" for status in statuses.values()) and unavailable and not failed, \
            "both runs must complete, the control with a required observation unavailable, and no check may fail"
    if condition == "incomplete-journey":
        return statuses[control_mode] == "incomplete" and "infrastructure-failure" not in statuses.values(), \
            "the control run must be recorded as incomplete"
    if condition == "infrastructure-failure":
        return statuses[control_mode] == "infrastructure-failure", "the control run must be recorded as an infrastructure failure"
    return False, "unknown control condition"


def _control_entry(for_contract, condition, origin, replays, contract, control_mode=None):
    """Compare one control pair and record how the comparison classified it."""
    entry = {"for_contract": for_contract, "condition": condition, "source": origin, "available": False, "reason": None,
             "classification": None, "comparable_pass": None, "fault": None, "runs": {}, "references": []}
    if set(replays) != set(MODES):
        entry["reason"] = "the control needs one scripted and one model-driven run"
        return entry
    runs = {mode: result for mode, (result, _) in replays.items()}
    sources = {mode: source for mode, (_, source) in replays.items()}
    entry["runs"] = {mode: {"scenario": run["campaign_scenario_id"], "contract": run["scenario_id"], "control": mode == control_mode,
                            "campaign_run_status": run["campaign_run_status"], "outcome_status": run["outcome_status"]}
                     for mode, run in runs.items()}
    entry["references"] = [sources[mode]["reference"] for mode in MODES]
    if control_mode:
        declared = sources[control_mode]["record"].get("control") or {}
        entry["fault"] = declared.get("fault")
        if declared.get("applied_by") != "campaign-runner":
            entry["reason"] = "the control run does not record that the campaign runner applied its fault"
            return entry
    shown, requirement = _control_shows_its_condition(condition, runs, control_mode)
    if not shown:
        entry["reason"] = f"the control runs do not show the condition: {requirement}"
        return entry
    observer = _pair_observer(contract, sources, {}, {}) if contract else None
    comparison = compare_runs(runs["scripted"], runs["model-driven"], observe_pair=observer)
    entry.update(available=True, classification=comparison["status"], comparable_pass=comparison["status"] == "pass",
                 differences=comparison["differences"])
    return entry


def _performed_controls(controls_dir, replays, contracts, scenario_of, judge, models_under_test):
    """Pair each control run the campaign runner performed with the same scenario's ordinary run in the other mode."""
    found = {}
    for directory in sorted(path for path in Path(controls_dir).glob("*/*") if (path / "run-record.json").exists()):
        try:
            record = json.loads((directory / "run-record.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        control, contract_id, mode = record.get("control"), record.get("contract_id"), record.get("mode")
        if not isinstance(control, dict) or mode not in MODES:
            continue
        for for_contract, performed in PERFORMED_CONTROLS.items():
            condition = performed["faults"].get(control.get("fault"))
            if condition is None or contract_id != performed["contract"] or for_contract not in replays or contract_id not in replays \
                    or record.get("scenario_id") != scenario_of.get(contract_id):
                continue
            entries = found.setdefault(for_contract, {})
            if condition in entries:
                entries[condition] = {**entries[condition], "available": False, "classification": None, "comparable_pass": None,
                                      "reason": "several control runs declare the fault for this condition"}
                continue
            other = next(name for name in MODES if name != mode)
            pair = {mode: _replay(directory, *contracts[contract_id], judge, models_under_test)}
            if other in replays[contract_id]:
                pair[other] = replays[contract_id][other]
            entries[condition] = _control_entry(for_contract, condition, "performed-by-campaign-runner", pair, contracts[contract_id][0], mode)
    return found

def _pair_observer(contract, sources, details, controls):
    def observe_pair(surface, evidence, pair):
        check = next((item for item in contract["checks"] if item["surface"] == surface and item["evidence"] == evidence), None)
        if check is None:
            return None
        control_checks = CONTROL_CHECKS.get(contract["id"], {})
        if check["id"] in control_checks:
            condition = control_checks[check["id"]]
            wanted = [condition] if condition else sorted({name for name in control_checks.values() if name})
            entries = [controls.get(name) for name in wanted]
            if any(entry is None or not entry["available"] for entry in entries):
                details[check["id"]] = {"controls": wanted, "observed": False}
                return None
            value = entries[0]["classification"] if condition else any(entry["comparable_pass"] for entry in entries)
            details[check["id"]] = {"controls": wanted, "observed": True, "classifications": {entry["condition"]: entry["classification"] for entry in entries}}
            return {"value": value, "pair": pair, "reference": "; ".join(reference for entry in entries for reference in entry["references"])}
        derive = PAIR_OBSERVERS.get((contract["id"], check["id"]))
        if derive is None:
            return None
        clauses = {name: bool(value) for name, value in derive(contract, sources, pair).items()}
        details[check["id"]] = clauses
        return {"value": all(clauses.values()), "pair": pair,
                "reference": "; ".join(sources[mode]["reference"] for mode in MODES)}
    return observe_pair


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
    campaign = Path(evidence_dir) / "campaigns" / campaign_id
    grouped, scenarios_of, not_judged, profile_of, label_of = {}, {}, {}, {}, {}
    for directory in sorted(path for path in (campaign / "tenders").glob("*/*") if (path / "run-record.json").exists()):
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
        # A contract may be judged in a profile under a stated caveat; the caveat travels with every verdict.
        label_of[contract_id] = ((profiles.get("profiles") or {}).get(profile_class) or {}).get("labels", {}).get(contract_id)
        scenarios_of.setdefault(contract_id, set()).add(record.get("scenario_id"))
        grouped.setdefault(contract_id, {})[mode] = directory
    # One ordinary scenario per contract: with several, nothing says which run is the contract's journey.
    for contract_id in [name for name, scenarios in scenarios_of.items() if len(scenarios) > 1]:
        directory = next(iter(grouped.pop(contract_id).values()))
        record = json.loads((directory / "run-record.json").read_text(encoding="utf-8"))
        not_judged[(contract_id, "ambiguous")] = {
            "contract_id": contract_id, "campaign_profile": record.get("campaign_profile"), "environment_profile": record.get("environment_profile"),
            "reason": "several scenarios are bound to this contract in this campaign"}

    replays = {contract_id: {mode: _replay(grouped[contract_id][mode], *contracts[contract_id], judge, models_under_test)
                             for mode in MODES if mode in grouped[contract_id]} for contract_id in sorted(grouped)}

    # Controls: pairs of preserved runs whose comparison is evidence for a control-reading contract.
    controls = {}
    for for_contract, composed in COMPOSED_CONTROLS.items():
        if for_contract not in replays:
            continue
        for condition, pairing in composed.items():
            pair = {mode: replays[source][mode] for mode, source in pairing.items() if mode in replays.get(source, {})}
            controls.setdefault(for_contract, {})[condition] = _control_entry(for_contract, condition, "composed-from-ordinary-runs", pair, None)
    scenario_of = {contract_id: next(iter(scenarios_of[contract_id])) for contract_id in replays}
    for for_contract, entries in _performed_controls(campaign / "controls", replays, contracts, scenario_of, judge, models_under_test).items():
        controls.setdefault(for_contract, {}).update(entries)

    visible, runs, comparisons = [], [], []
    for contract_id in sorted(replays):
        contract = contracts[contract_id][0]
        replayed = {mode: result for mode, (result, _) in replays[contract_id].items()}
        comparison = None
        if len(replayed) == 2:
            details = {}
            observer = _pair_observer(contract, {mode: source for mode, (_, source) in replays[contract_id].items()}, details,
                                      controls.get(contract_id, {}))
            comparison = {"scenario_id": contract_id,
                          **compare_runs(replayed["scripted"], replayed["model-driven"], observe_pair=observer),
                          "pair_observation": details}
            comparisons.append(comparison)
        for run in replayed.values():
            run["profile_label"] = label_of.get(contract_id)
        runs.extend(replayed.values())
        decisive = next((run for run in replayed.values() if run["outcome_status"] == "fail"),
                        replayed.get("scripted") or next(iter(replayed.values())))
        visible.append({
            "scenario_id": contract_id, "contract_sha256": contract_hash(contract), "status": _combine(replayed, comparison),
            "modes": {mode: run["outcome_status"] for mode, run in replayed.items()},
            "campaign_profile": profile_of[next(iter(grouped[contract_id].values()))],
            "profile_label": label_of.get(contract_id),
            "environment_profile": decisive["environment_profile"], "deterministic": decisive["deterministic"],
        })
    summary = {"contracts": len(visible), **{status: sum(1 for item in visible if item["status"] == status)
                                              for status in ("pass", "fail", "inconclusive")},
               "not_judged": len({key[0] for key in not_judged}),
               "judged_with_label": sum(1 for item in visible if item["profile_label"])}
    report = {"campaign": campaign_id, "summary": summary, "results": visible, "runs": runs, "comparisons": comparisons,
              "controls": [entry for for_contract in sorted(controls) for entry in controls[for_contract].values()],
              "not_judged": sorted(not_judged.values(), key=lambda item: (item["contract_id"], item["reason"])),
              "qualitative_label": QUALITATIVE_LABEL,
              "note": "One verdict per contract. Not-judged contracts and control runs are never counted. Advisory; not a qualification decision."}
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
