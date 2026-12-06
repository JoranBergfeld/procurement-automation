"""Judging preserved campaign evidence (campaign-oracle-observations/v1) with the existing oracle."""

import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from oracle import contract_hash
from oracle.campaign import evaluate_campaign

PROFILES = {
    "campaign_profiles": {"ci-local": {"*": "local-simulation"},
                          "deployed": {"prod-sim": "deployed-two-region", "test": "deployed-single-region"}},
    "profiles": {
        "local-simulation": {"not_judged": {}, "labels": {"CASE-905": "confirmation in this profile is the labelled local simulation"}},
        "deployed-two-region": {"not_judged": {"SIM-001": "fixture precondition (controlled stub) absent in this profile"}},
        "deployed-single-region": {"not_judged": {"SIM-001": "fixture precondition (controlled stub) absent in this profile",
                                                  "CASE-900": "requires a second region"}},
    },
}


def contract(identifier):
    return {
        "id": identifier, "intent": f"Synthetic campaign scenario {identifier}", "scenario_group": "campaign-group",
        "risk": "synthetic", "stories": [1], "decisions": ["https://example.test/decision"],
        "actors": [{"id": "officer", "description": "Fictional officer"}],
        "fixtures": [{"id": "fixture", "description": "Synthetic fixture"}], "actor_surface": "officer-portal",
        "checks": [
            {"id": "status", "kind": "required", "severity": "serious", "surface": "audit-export",
             "evidence": "requirements.status", "operator": "equals", "expected": "approved"},
            {"id": "scope", "kind": "required", "severity": "non-serious", "surface": "officer-portal",
             "evidence": "escalation.blocking_scope", "operator": "equals", "expected": "case-limit"},
        ],
    }


class Evidence:
    """Writes a campaign evidence directory the way the campaign runner does."""

    def __init__(self, root):
        self.root = Path(root)
        (self.root / "contracts").mkdir()
        (self.root / "approvals").mkdir()

    def approve(self, identifier, *, approved=True):
        item = contract(identifier)
        (self.root / "contracts" / f"{identifier}.json").write_text(json.dumps(item), encoding="utf-8")
        if approved:
            (self.root / "approvals" / f"{identifier}.json").write_text(json.dumps(
                {"approver": "maintainer", "contract_sha256": contract_hash(item)}), encoding="utf-8")
        return item

    def run(self, identifier, mode, *, status="completed", values=None, profile="ci-local", environment=None, tamper=False,
            pair_checks=(), surfaces=None, changes=None, derivations=None, scenario=None, control=None):
        values = {"requirements.status": "approved", "escalation.blocking_scope": "case-limit"} if values is None else values
        surfaces = surfaces or {"requirements.status": "audit-export", "escalation.blocking_scope": "officer-portal"}
        observations = {"format": "campaign-oracle-observations/v1", "contract_id": identifier,
                        "scenario_id": scenario or identifier.lower(), "mode": mode, "pair_checks": list(pair_checks), "observations": [
                            {"surface": surfaces[name], "evidence": name, "available": True, "value": value,
                             **({"derivation": derivations[name]} if name in (derivations or {}) else {}),
                             "source": {"identity": "auditor", "path": "/audit", "http_status": 200, "response_sha256": "0" * 64}}
                            if value is not None else
                            {"surface": surfaces[name], "evidence": name, "available": False, "reason": "not provided", "source": None}
                            for name, value in values.items()]}
        campaign = self.root / "campaigns" / "CAMP1"
        # A declared control is an extra run the campaign runner performs itself; it is written outside ``tenders/``.
        directory = campaign / "controls" / (scenario or identifier.lower()) / control["id"] if control else \
            campaign / "tenders" / (scenario or identifier.lower()) / mode
        directory.mkdir(parents=True)
        text = json.dumps(observations)
        (directory / "oracle-observations.json").write_text(text + (" " if tamper else ""), encoding="utf-8")
        record = {"campaign_id": "CAMP1", "scenario_id": scenario or identifier.lower(), "mode": mode, "contract_id": identifier,
                  "pair_checks": list(pair_checks), "status": status, "reason": None if status == "completed" else "stage did not complete",
                  "campaign_profile": profile, "environment_profile": environment or {"ci-local": "ci-local-loopback", "deployed": "prod-sim"}.get(profile, "unknown"),
                  "application_version": "app-1", "release": "release-1",
                  "policy_version": "policy-1", "input_profile": f"{identifier.lower()}:abc", "duration_seconds": 3.5,
                  "scenario_intent_sha256": "1" * 64, "repetitions": 1,
                  "uncertainty": "One repetition per mode; nothing further is estimated",
                  "model": {"provider": "azure-ai-foundry", "name": "actor-model", "version": "1", "identity_verified": False,
                            "settings": {"temperature": 0}} if mode == "model-driven" else None,
                  "cost": {"currency": None, "amount": None, "model_calls": 0, "input_tokens": None, "output_tokens": None, "compute_seconds": 3.5},
                  "evidence": {"oracle_observations": {"reference": "x", "sha256": hashlib.sha256(text.encode()).hexdigest()}}}
        if control:
            record["control"] = {"declared_in": "scenario", "applied_by": "campaign-runner", **control}
        for key, value in (changes or {}).items():
            if value is None:
                record.pop(key, None)
            else:
                record[key] = value
        (directory / "run-record.json").write_text(json.dumps(record), encoding="utf-8")

    def real_contract(self, identifier):
        source = Path(__file__).resolve().parents[1]
        for folder in ("contracts", "approvals"):
            (self.root / folder / f"{identifier}.json").write_text(
                (source / folder / f"{identifier}.json").read_text(encoding="utf-8"), encoding="utf-8")
        return json.loads((self.root / "contracts" / f"{identifier}.json").read_text(encoding="utf-8"))

    def match_001_values(self):
        item = self.real_contract("MATCH-001")
        pair = ["shared-comparison-preconditions", "mode-specific-measurements"]
        run_checks = [check for check in item["checks"] if check["id"] not in pair]
        values = {check["evidence"]: ("no other supplier content shown" if check["kind"] == "forbidden" else True) for check in run_checks}
        return pair, values, {check["evidence"]: check["surface"] for check in run_checks}

    def match_pair(self, both=None, **model_changes):
        """Both modes of the real MATCH-001 contract, with its two pair-level checks declared."""
        pair, values, surfaces = self.match_001_values()
        self.run("MATCH-001", "scripted", values=values, surfaces=surfaces, pair_checks=pair, changes=both)
        self.run("MATCH-001", "model-driven", values=values, surfaces=surfaces, pair_checks=pair, changes={**(both or {}), **model_changes})
        return self.evaluate()

    def match_002(self, *, controls=("model-endpoint-unavailable", "stop-after-first-stage", "withhold-observations"), overrides=None):
        """The ordinary MATCH-001 and MATCH-002 pairs, plus the control runs the runner performs for the MATCH-001 scenario."""
        item = self.real_contract("MATCH-002")
        pair, values, surfaces = self.match_001_values()
        for mode in ("scripted", "model-driven"):
            self.run("MATCH-001", mode, values=values, surfaces=surfaces, pair_checks=pair)
            self.run("MATCH-002", mode, values={}, pair_checks=[check["id"] for check in item["checks"]])
        performed = {
            "model-endpoint-unavailable": dict(mode="model-driven", status="infrastructure-failure"),
            "stop-after-first-stage": dict(mode="scripted", status="incomplete"),
            "withhold-observations": dict(mode="scripted", values={name: None for name in values}),
        }
        for fault in controls:
            run = {"values": values, **performed[fault], **(overrides or {}).get(fault, {})}
            self.run("MATCH-001", run.pop("mode"), surfaces=surfaces, pair_checks=pair, control={"id": fault, "fault": fault}, **run)
        return self.evaluate()
    def evaluate(self, **kwargs):
        return evaluate_campaign(self.root, "CAMP1", contracts_dir=self.root / "contracts",
                                 approvals_dir=self.root / "approvals", profiles=PROFILES, **kwargs)


class CampaignEvaluationTests(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.evidence = Evidence(self._directory.name)

    def test_matched_pair_is_judged_once_per_contract_with_both_modes_reported(self):
        item = self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted")
        self.evidence.run("CASE-900", "model-driven")
        visible, report = self.evidence.evaluate()
        self.assertEqual(visible, [{"scenario_id": "CASE-900", "contract_sha256": contract_hash(item), "status": "pass",
                                    "modes": {"scripted": "pass", "model-driven": "pass"}, "campaign_profile": "ci-local",
                                    "environment_profile": "ci-local-loopback", "profile_label": None,
                                    "deterministic": report["runs"][0]["deterministic"]}])
        self.assertEqual([(run["mode"], run["outcome_status"], run["model_runtime_status"]) for run in report["runs"]],
                         [("scripted", "pass", "not-applicable"), ("model-driven", "pass", "configured")])
        self.assertEqual(report["comparisons"][0]["scenario_id"], "CASE-900")
        self.assertEqual(report["not_judged"], [])

    def test_a_failure_in_either_mode_fails_the_contract_and_missing_evidence_is_inconclusive(self):
        self.evidence.approve("CASE-900")
        self.evidence.approve("CASE-901")
        self.evidence.run("CASE-900", "scripted")
        self.evidence.run("CASE-900", "model-driven", values={"requirements.status": "draft", "escalation.blocking_scope": "case-limit"})
        self.evidence.run("CASE-901", "scripted", values={"requirements.status": "approved", "escalation.blocking_scope": None})
        visible, _ = self.evidence.evaluate()
        self.assertEqual({item["scenario_id"]: (item["status"], item["modes"]) for item in visible}, {
            "CASE-900": ("fail", {"scripted": "pass", "model-driven": "fail"}),
            "CASE-901": ("inconclusive", {"scripted": "inconclusive"})})
        self.assertTrue(any(entry["status"] == "fail" and entry["severity"] == "serious" for entry in visible[0]["deterministic"]))

    def test_a_model_actor_that_did_not_finish_leaves_the_scripted_verdict_and_stays_visible(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted")
        self.evidence.run("CASE-900", "model-driven", status="incomplete")
        visible, _ = self.evidence.evaluate()
        self.assertEqual((visible[0]["status"], visible[0]["modes"]), ("pass", {"scripted": "pass", "model-driven": "incomplete"}))
        self.evidence.approve("CASE-902")
        self.evidence.run("CASE-902", "model-driven")
        only_model = [item for item in self.evidence.evaluate()[0] if item["scenario_id"] == "CASE-902"][0]
        self.assertEqual(only_model["status"], "inconclusive")

    def test_infrastructure_failure_and_tampered_observations_are_never_judged_as_passes(self):
        self.evidence.approve("CASE-900")
        self.evidence.approve("CASE-901")
        self.evidence.run("CASE-900", "scripted", status="infrastructure-failure")
        self.evidence.run("CASE-901", "scripted", tamper=True)
        visible, report = self.evidence.evaluate()
        self.assertEqual({item["scenario_id"]: (item["status"], item["modes"]["scripted"]) for item in visible},
                         {"CASE-900": ("inconclusive", "infrastructure-failure"), "CASE-901": ("inconclusive", "infrastructure-failure")})
        self.assertIn("does not match", [run for run in report["runs"] if run["scenario_id"] == "CASE-901"][0]["outcome_reason"])

    def test_contracts_outside_a_profile_or_without_approval_are_not_judged_and_not_counted(self):
        self.evidence.approve("SIM-001")
        self.evidence.approve("CASE-900")
        self.evidence.approve("DRAFT-001", approved=False)
        for identifier in ("SIM-001", "CASE-900", "DRAFT-001"):
            self.evidence.run(identifier, "scripted", profile="deployed")
        self.evidence.approve("CASE-903")
        self.evidence.run("CASE-903", "scripted", profile="somewhere-else")
        self.evidence.approve("CASE-904")
        self.evidence.run("CASE-904", "scripted", profile="deployed", environment="test")
        visible, report = self.evidence.evaluate()
        self.assertEqual([item["scenario_id"] for item in visible], ["CASE-900", "CASE-904"])
        self.assertEqual({(item["contract_id"], item["reason"]) for item in report["not_judged"]}, {
            ("SIM-001", "fixture precondition (controlled stub) absent in this profile"),
            ("DRAFT-001", "contract is unknown or has no approval for its exact current hash"),
            ("CASE-903", "campaign profile 'somewhere-else' in environment 'unknown' is not declared in oracle/profiles.json")})

    def test_the_same_contract_can_be_judged_in_one_environment_and_not_in_another(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted", profile="deployed", environment="test")
        visible, report = self.evidence.evaluate()
        self.assertEqual(visible, [])
        self.assertEqual(report["not_judged"], [{"contract_id": "CASE-900", "campaign_profile": "deployed",
                                                 "environment_profile": "test", "reason": "requires a second region"}])

    def test_pair_level_checks_stay_inconclusive_without_pair_evidence(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted", pair_checks=["scope"])
        self.evidence.run("CASE-900", "model-driven", pair_checks=["scope"])
        visible, report = self.evidence.evaluate()
        self.assertEqual(visible[0]["status"], "inconclusive")
        self.assertEqual(report["comparisons"][0]["pair_status"], "inconclusive")

    def test_match_001_pair_checks_are_observed_from_the_two_preserved_run_records(self):
        visible, report = self.evidence.match_pair()
        comparison = report["comparisons"][0]
        self.assertEqual((visible[0]["status"], visible[0]["modes"]),
                         ("pass", {"scripted": "pending-pair-checks", "model-driven": "pending-pair-checks"}))
        self.assertEqual((comparison["pair_status"], [check["status"] for check in comparison["pair_checks"]]), ("pass", ["pass", "pass"]))
        self.assertEqual([item["provenance"] for item in comparison["pair_evidence"]], ["matched", "matched"])
        self.assertIn("run-record.json", comparison["pair_evidence"][0]["reference"])
        self.assertTrue(all(comparison["pair_observation"]["shared-comparison-preconditions"].values()))

    def test_a_run_record_that_omits_a_precondition_or_a_measurement_fails_its_pair_check(self):
        for changes, failing in (({"both": {"policy_version": None}}, "shared-comparison-preconditions"),
                                 ({"scenario_intent_sha256": "2" * 64}, "shared-comparison-preconditions"),
                                 ({"uncertainty": None}, "mode-specific-measurements"),
                                 ({"model": {"provider": "p", "name": "actor-model", "version": "1", "identity_verified": False}},
                                  "mode-specific-measurements"),
                                 ({"statistically_significant": True}, "mode-specific-measurements")):
            with tempfile.TemporaryDirectory() as directory:
                visible, report = Evidence(directory).match_pair(**changes)
            statuses = {check["id"]: check["status"] for check in report["comparisons"][0]["pair_checks"]}
            self.assertEqual(statuses[failing], "fail", changes)
            self.assertEqual(visible[0]["status"], "fail", changes)

    def test_runs_that_are_not_a_matched_pair_leave_pair_checks_inconclusive(self):
        visible, report = self.evidence.match_pair(application_version="app-2")
        self.assertEqual((visible[0]["status"], report["comparisons"][0]["status"], report["comparisons"][0]["pair_status"]),
                         ("inconclusive", "not-comparable", "inconclusive"))

    def test_a_contract_judged_under_a_profile_caveat_carries_that_label_with_its_verdict(self):
        for identifier in ("CASE-900", "CASE-905"):
            self.evidence.approve(identifier)
            self.evidence.run(identifier, "scripted")
        visible, report = self.evidence.evaluate()
        labels = {item["scenario_id"]: item["profile_label"] for item in visible}
        self.assertEqual(labels, {"CASE-900": None, "CASE-905": "confirmation in this profile is the labelled local simulation"})
        self.assertEqual({run["scenario_id"]: run["profile_label"] for run in report["runs"]}, labels)
        self.assertEqual(report["summary"]["judged_with_label"], 1)
        with tempfile.TemporaryDirectory() as directory:
            deployed = Evidence(directory)
            deployed.approve("CASE-905")
            deployed.run("CASE-905", "scripted", profile="deployed")
            self.assertIsNone(deployed.evaluate()[0][0]["profile_label"])

    def test_checks_that_rest_on_a_state_projection_are_listed_per_run(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted", derivations={"requirements.status": "field", "escalation.blocking_scope": "projection"})
        self.evidence.approve("CASE-901")
        self.evidence.run("CASE-901", "scripted")
        _, report = self.evidence.evaluate()
        by_contract = {run["scenario_id"]: run for run in report["runs"]}
        self.assertEqual(by_contract["CASE-900"]["evidence_derivation"],
                         {"projection": ["scope"], "field": ["status"], "undeclared": []})
        self.assertEqual(by_contract["CASE-901"]["evidence_derivation"],
                         {"projection": [], "field": [], "undeclared": ["scope", "status"]})

    def test_match_002_is_judged_on_the_comparisons_of_its_declared_control_runs(self):
        visible, report = self.evidence.match_002()
        verdicts = {item["scenario_id"]: item["status"] for item in visible}
        self.assertEqual(verdicts, {"MATCH-001": "pass", "MATCH-002": "pass"})
        comparison = next(item for item in report["comparisons"] if item["scenario_id"] == "MATCH-002")
        self.assertEqual({check["id"]: check["status"] for check in comparison["pair_checks"]}, {
            "incompatible-pair-not-comparable": "pass", "missing-evidence-inconclusive": "pass", "incomplete-journey-distinguished": "pass",
            "infrastructure-failure-distinguished": "pass", "invalid-pair-never-passes": "pass"})
        self.assertEqual({item["condition"]: item["classification"] for item in report["controls"]}, {
            "incompatible-pair": "not-comparable", "missing-evidence": "inconclusive", "incomplete-journey": "incomplete",
            "infrastructure-failure": "infrastructure-failure"})
        # Control runs are evidence for MATCH-002 only: they are never verdicts and never counted.
        self.assertEqual(report["summary"]["contracts"], 2)
        self.assertTrue(all(run.get("control") is None for run in report["runs"]))

    def test_a_missing_control_or_one_that_does_not_show_its_condition_leaves_match_002_inconclusive(self):
        cases = {
            "no infrastructure control": dict(controls=("stop-after-first-stage", "withhold-observations")),
            "cut-short control completed": dict(overrides={"stop-after-first-stage": {"status": "completed"}}),
            "fault not applied by the runner": dict(overrides={"model-endpoint-unavailable": {
                "changes": {"control": {"id": "model-endpoint-unavailable", "fault": "model-endpoint-unavailable", "applied_by": "scenario"}}}}),
            "withheld control has all evidence": dict(overrides={"withhold-observations": {"values": None}}),
        }
        for name, arguments in cases.items():
            with tempfile.TemporaryDirectory() as directory:
                evidence = Evidence(directory)
                if arguments.get("overrides", {}).get("withhold-observations"):
                    arguments["overrides"]["withhold-observations"]["values"] = evidence.match_001_values()[1]
                visible, report = evidence.match_002(**arguments)
            verdicts = {item["scenario_id"]: item["status"] for item in visible}
            self.assertEqual(verdicts, {"MATCH-001": "pass", "MATCH-002": "inconclusive"}, name)
            comparison = next(item for item in report["comparisons"] if item["scenario_id"] == "MATCH-002")
            statuses = {check["id"]: check["status"] for check in comparison["pair_checks"]}
            # Absence of a false pass cannot be established without every control.
            self.assertEqual(statuses["invalid-pair-never-passes"], "inconclusive", name)
            self.assertEqual(statuses["incompatible-pair-not-comparable"], "pass", name)
    def test_two_ordinary_scenarios_for_one_contract_are_not_judged(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted")
        self.evidence.run("CASE-900", "scripted", scenario="another-scenario")
        visible, report = self.evidence.evaluate()
        self.assertEqual(visible, [])
        self.assertEqual(report["not_judged"][0]["reason"], "several scenarios are bound to this contract in this campaign")

    def test_a_revision_timeout_cannot_be_arranged_against_the_real_fence_so_rev_002_is_not_judged_there(self):
        declared = json.loads((Path(__file__).resolve().parents[1] / "profiles.json").read_text(encoding="utf-8"))
        for identifier in ("REV-001", "REV-002"):
            self.evidence.real_contract(identifier)
            self.evidence.run(identifier, "scripted", values={}, profile="deployed", environment="prod-sim")
        visible, report = evaluate_campaign(self.evidence.root, "CAMP1", contracts_dir=self.evidence.root / "contracts",
                                            approvals_dir=self.evidence.root / "approvals", profiles=declared)
        self.assertEqual([item["scenario_id"] for item in visible], ["REV-001"])
        self.assertEqual([item["contract_id"] for item in report["not_judged"]], ["REV-002"])
        self.assertIn("timeout", report["not_judged"][0]["reason"])
    def test_command_writes_both_files_and_a_completed_process_is_not_a_pass(self):
        self.evidence.approve("CASE-900")
        self.evidence.run("CASE-900", "scripted", values={"requirements.status": "draft", "escalation.blocking_scope": "case-limit"})
        (self.evidence.root / "profiles.json").write_text(json.dumps(PROFILES), encoding="utf-8")
        out, report = self.evidence.root / "visible-results.json", self.evidence.root / "report.json"
        completed = subprocess.run(
            [sys.executable, "-m", "oracle.campaign", "--evidence-dir", str(self.evidence.root), "--campaign", "CAMP1",
             "--contracts-dir", str(self.evidence.root / "contracts"), "--approvals-dir", str(self.evidence.root / "approvals"),
             "--profiles", str(self.evidence.root / "profiles.json"), "--out", str(out), "--report", str(report)],
            cwd=Path(__file__).resolve().parents[2], capture_output=True, text=True)
        self.assertEqual(completed.returncode, 0, completed.stderr)
        self.assertEqual(json.loads(out.read_text(encoding="utf-8"))[0]["status"], "fail")
        self.assertEqual(json.loads(report.read_text(encoding="utf-8"))["summary"],
                         {"contracts": 1, "pass": 0, "fail": 1, "inconclusive": 0, "not_judged": 0, "judged_with_label": 0})


if __name__ == "__main__":
    unittest.main()
