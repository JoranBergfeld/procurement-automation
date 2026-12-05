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
        "local-simulation": {"not_judged": {}},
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

    def run(self, identifier, mode, *, status="completed", values=None, profile="ci-local", environment=None, tamper=False, pair_checks=()):
        values = {"requirements.status": "approved", "escalation.blocking_scope": "case-limit"} if values is None else values
        surfaces = {"requirements.status": "audit-export", "escalation.blocking_scope": "officer-portal"}
        observations = {"format": "campaign-oracle-observations/v1", "contract_id": identifier,
                        "scenario_id": identifier.lower(), "mode": mode, "pair_checks": list(pair_checks), "observations": [
                            {"surface": surfaces[name], "evidence": name, "available": True, "value": value,
                             "source": {"identity": "auditor", "path": "/audit", "http_status": 200, "response_sha256": "0" * 64}}
                            if value is not None else
                            {"surface": surfaces[name], "evidence": name, "available": False, "reason": "not provided", "source": None}
                            for name, value in values.items()]}
        directory = self.root / "campaigns" / "CAMP1" / "tenders" / identifier.lower() / mode
        directory.mkdir(parents=True)
        text = json.dumps(observations)
        (directory / "oracle-observations.json").write_text(text + (" " if tamper else ""), encoding="utf-8")
        record = {"campaign_id": "CAMP1", "scenario_id": identifier.lower(), "mode": mode, "contract_id": identifier,
                  "pair_checks": list(pair_checks), "status": status, "reason": None if status == "completed" else "stage did not complete",
                  "campaign_profile": profile, "environment_profile": environment or {"ci-local": "ci-local-loopback", "deployed": "prod-sim"}.get(profile, "unknown"),
                  "application_version": "app-1", "release": "release-1",
                  "policy_version": "policy-1", "input_profile": f"{identifier.lower()}:abc", "duration_seconds": 3.5,
                  "model": {"provider": "azure-ai-foundry", "name": "actor-model", "version": "1", "identity_verified": False}
                  if mode == "model-driven" else None,
                  "cost": {"currency": None, "amount": None, "model_calls": 0, "input_tokens": None, "output_tokens": None, "compute_seconds": 3.5},
                  "evidence": {"oracle_observations": {"reference": "x", "sha256": hashlib.sha256(text.encode()).hexdigest()}}}
        (directory / "run-record.json").write_text(json.dumps(record), encoding="utf-8")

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
                                    "environment_profile": "ci-local-loopback",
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
        self.assertEqual(json.loads(report.read_text(encoding="utf-8"))["summary"], {"contracts": 1, "pass": 0, "fail": 1, "inconclusive": 0, "not_judged": 0})


if __name__ == "__main__":
    unittest.main()
