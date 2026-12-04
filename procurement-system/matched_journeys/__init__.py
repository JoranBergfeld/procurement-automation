"""Matched scripted and model-driven supplier journeys over the real product portals (#84).

Each mode runs in its own freshly provisioned loopback environment. Actors receive only their task input;
separate read-only identities observe the outcome, and the oracle judges those observations.
"""

from datetime import datetime, timezone
import json
from pathlib import Path
import time
import uuid

from oracle import InfrastructureFailure, JourneyIncomplete, compare_runs, contract_hash, run_matched_journey

from . import journeys
from .browser import BrowserUnavailable, launch_browser
from .environment import REPOSITORY_ROOT, LocalEnvironment, application_version

__all__ = ["run_matched_pair", "SUPPORTED_SCENARIOS"]

# MATCH-002 needs a second supplier canary fixture and pair-level observations that do not exist yet.
SUPPORTED_SCENARIOS = ("MATCH-001",)


def _load(scenario):
    path = REPOSITORY_ROOT / "oracle" / "contracts" / f"{scenario}.json"
    approval_path = REPOSITORY_ROOT / "oracle" / "approvals" / f"{scenario}.json"
    contract = json.loads(path.read_text(encoding="utf-8"))
    approval = json.loads(approval_path.read_text(encoding="utf-8")) if approval_path.exists() else None
    return contract, approval


def _metadata(contract, mode, policy_version, app_version, conditions, model):
    return {
        "environment_profile": LocalEnvironment.profile,
        "application_version": app_version,
        "policy_version": policy_version,
        "input_profile": journeys.INPUT_PROFILE,
        "evidence_requirements": [check["id"] for check in contract["checks"]],
        "execution_conditions": conditions,
        "adapter_status": "configured",
        # Observations come from the same application and shared SQLite store under impersonable identities.
        "evidence_adapter_status": "not-independently-protected",
        "model_runtime_status": ("configured" if model else "not-configured") if mode == "model-driven"
        else "not-applicable",
        **({"model": model} if mode == "model-driven" and model else {}),
        "evidence_references": {check["id"]: f"{mode}/observations.json#{check['id']}" for check in contract["checks"]
                                if check["id"] not in journeys.PAIR_CHECKS},
    }


def _run_mode(contract, approval, mode, *, model_client, browser_channel, app_version, evidence_dir, max_turns):
    transcript, evidence_log = [], {}
    usage = {"calls": 0, "prompt_tokens": 0, "completion_tokens": 0, "served_model": None}
    model = model_client.describe() if model_client is not None else None
    conditions = {"actor": "scripted-browser-human" if mode == "scripted" else "model-driven-browser-human",
                  "browser": {"engine": "chromium", "channel": browser_channel or "bundled", "launched": False},
                  **({"max_turns": max_turns, "model_settings": (model or {}).get("settings")}
                     if mode == "model-driven" else {})}
    journey = ({"steps": journeys.SCRIPTED_STEPS} if mode == "scripted"
               else {"persona": journeys.PERSONA, "goal": journeys.GOAL})
    environment = {"profile": LocalEnvironment.profile, "provisioned": False, "cleanup": "not-attempted"}

    def run_without_environment(reason, error):
        def actor(*_):
            raise error(reason)
        return run_matched_journey(contract, mode=mode, journey=journey, actor=actor,
                                   observe=lambda *_: None, approval=approval, pair_checks=journeys.PAIR_CHECKS,
                                   metadata=_metadata(contract, mode, None, app_version, conditions, model))

    started = time.perf_counter()
    prerequisite = None
    if mode == "model-driven" and model_client is None:
        prerequisite = "Model runtime is not configured; no model endpoint was called"
        record = run_without_environment(prerequisite, JourneyIncomplete)
    else:
        try:
            with launch_browser(browser_channel) as (browser, browser_description):
                conditions["browser"] = {**browser_description, "launched": True}
                env = LocalEnvironment()
                try:
                    with env:
                        environment = env.record
                        policy_version = journeys.prepare(env)
                        actor = (journeys.scripted_actor(env, browser, transcript) if mode == "scripted"
                                 else journeys.model_actor(env, browser, model_client, transcript, usage,
                                                           max_turns=max_turns))
                        record = run_matched_journey(
                            contract, mode=mode, journey=journey, actor=actor, approval=approval,
                            pair_checks=journeys.PAIR_CHECKS,
                            observe=journeys.observer(env, contract, evidence_log),
                            metadata=_metadata(contract, mode, policy_version, app_version,
                                               {**conditions, "node_version": env.record.get("node_version")},
                                               model),
                        )
                except InfrastructureFailure as error:
                    record = run_without_environment(str(error), InfrastructureFailure)
                environment = env.record
        except BrowserUnavailable as error:
            prerequisite = f"Browser unavailable: {error}; no synthetic human could use the portal"
            record = run_without_environment(prerequisite, JourneyIncomplete)

    record["cost"]["compute_seconds"] = time.perf_counter() - started
    if mode == "model-driven":
        record["cost"]["input_tokens"] = usage["prompt_tokens"] if usage["calls"] else None
        record["cost"]["output_tokens"] = usage["completion_tokens"] if usage["calls"] else None
        record["model_calls"] = usage["calls"]
        if record.get("model") and usage["served_model"]:
            record["model"] = {**record["model"], "served_name": usage["served_model"], "identity_verified": False}
    record["environment"] = environment
    record["repetitions"] = 1
    record["uncertainty"] = ("One repetition per mode; no variance, statistical significance or production "
                             "reliability is estimated or claimed")
    if prerequisite:
        record["prerequisite_unavailable"] = prerequisite

    mode_dir = Path(evidence_dir) / mode
    mode_dir.mkdir(parents=True, exist_ok=True)
    (mode_dir / "observations.json").write_text(json.dumps(evidence_log, indent=2, sort_keys=True), encoding="utf-8")
    (mode_dir / "run-record.json").write_text(json.dumps(record, indent=2, sort_keys=True), encoding="utf-8")
    (mode_dir / "actor-transcript.json").write_text(json.dumps(transcript, indent=2), encoding="utf-8")
    return record


def run_matched_pair(scenario, *, evidence_dir, model_client=None, browser_channel=None, max_turns=8):
    """Run both modes, compare them, and preserve the report under evidence_dir (outside each environment)."""
    if scenario not in SUPPORTED_SCENARIOS:
        raise ValueError(f"{scenario} has no product journey fixture; supported: {', '.join(SUPPORTED_SCENARIOS)}")
    contract, approval = _load(scenario)
    run_id = str(uuid.uuid4())
    evidence_dir = Path(evidence_dir) / run_id
    app_version = application_version()
    runs = {
        mode: _run_mode(contract, approval, mode, model_client=model_client, browser_channel=browser_channel,
                        app_version=app_version,
                        evidence_dir=evidence_dir, max_turns=max_turns)
        for mode in ("scripted", "model-driven")
    }
    comparison = compare_runs(runs["scripted"], runs["model-driven"],
                              observe_pair=journeys.pair_observer(evidence_dir, contract))
    prerequisites = [run["prerequisite_unavailable"] for run in runs.values() if "prerequisite_unavailable" in run]
    cleanup_failures = [f"{mode}: {run['environment']['cleanup']}" for mode, run in runs.items()
                        if run["environment"]["cleanup"].startswith("failed")]
    report = {
        "run_id": run_id,
        "scenario_id": scenario,
        "contract_sha256": contract_hash(contract),
        "recorded_at": datetime.now(timezone.utc).isoformat(),
        "classification": "inconclusive" if prerequisites else comparison["status"],
        "prerequisites_unavailable": prerequisites,
        "cleanup_failures": cleanup_failures,
        "evidence_directory": str(evidence_dir),
        "comparison": comparison,
    }
    (evidence_dir / "report.json").write_text(json.dumps(report, indent=2, sort_keys=True), encoding="utf-8")
    return report
