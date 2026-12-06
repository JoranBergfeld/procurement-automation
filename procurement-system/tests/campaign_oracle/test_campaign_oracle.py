import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent))

from campaign_oracle import evaluate  # noqa: E402
from campaign_oracle.__main__ import main  # noqa: E402
from oracle import contract_hash  # noqa: E402

CONTRACT = json.loads((ROOT.parent / "oracle" / "contracts" / "CASE-001.json").read_text(encoding="utf-8"))


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    text = json.dumps(value)
    path.write_text(text, encoding="utf-8")
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def campaign(directory, *, observed=None, status="completed", modes=("scripted", "model-driven"), contract_id="CASE-001"):
    """Preserved evidence as the campaign job writes it, for one scenario."""
    observed = observed if observed is not None else {check["evidence"]: check["expected"] for check in CONTRACT["checks"]}
    root = Path(directory) / "campaigns" / "TEST0001"
    runs = []
    for mode in modes:
        run_dir = root / "tenders" / "case-001" / mode
        evidence = {}
        if contract_id:
            evidence["oracle_observations"] = {
                "reference": f"campaigns/TEST0001/tenders/case-001/{mode}/oracle-observations.json",
                "sha256": write(run_dir / "oracle-observations.json", {
                    "format": "campaign-oracle-observations/v1", "contract_id": contract_id, "scenario_id": "case-001", "mode": mode,
                    "pair_checks": [],
                    "observations": [
                        {"surface": check["surface"], "evidence": check["evidence"], "available": True, "value": observed[check["evidence"]],
                         "source": {"identity": "auditor-case-001", "path": "/audit/cases/CASE-001-SYNTHETIC", "http_status": 200,
                                    "response_sha256": "0" * 64}}
                        if check["evidence"] in observed else
                        {"surface": check["surface"], "evidence": check["evidence"], "available": False,
                         "reason": "The read-only view did not provide this evidence", "source": None}
                        for check in CONTRACT["checks"]
                    ],
                }),
            }
        model = {"provider": "azure-ai-foundry", "name": "synthetic-model", "version": "1", "served_name": "synthetic-model-1",
                 "settings": {"temperature": 0}, "identity_verified": False} if mode == "model-driven" else None
        write(run_dir / "run-record.json", {
            "campaign_id": "TEST0001", "scenario_id": "case-001", "contract_id": contract_id, "mode": mode, "pair_checks": [],
            "workspace": f"TENDER-TEST0001-T01-{mode[0].upper()}-SYNTHETIC", "status": status,
            "reason": None if status == "completed" else "A stage that later stages depend on did not complete",
            "surface": "http-portal-routes-and-supplier-gateway-no-browser", "browser": "not-used",
            "environment_profile": "local-loopback", "application_version": "test", "policy_version": "no-case-limits-fixture",
            "input_profile": "case-001:0123456789abcdef", "duration_seconds": 12.5, "repetitions": 1,
            "uncertainty": "One repetition per mode", "model": model,
            "model_runtime_status": "configured" if model else "not-applicable",
            "cost": {"currency": None, "amount": None, "input_tokens": 100 if model else None, "output_tokens": 10 if model else None,
                     "compute_seconds": 12.5},
            "stages": [{"stage_id": "create-correct-approve", "status": status,
                        "actions": [{"operation": "approve_requirements", "http_status": 303}]}],
            "lifecycle_facts": None if contract_id else {"award_signed_simulated": True}, "evidence": evidence,
        })
        runs.append({"scenario_id": "case-001", "mode": mode, "status": status, "evidence": evidence})
    write(root / "summary.json", {"campaign_id": "TEST0001", "runs": runs})
    return root


class CampaignOracleTest(unittest.TestCase):
    def judge(self, **options):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = campaign(directory.name, **options)
        self.output = Path(directory.name) / "oracle"
        return evaluate(directory.name, self.output)

    def by_type(self, report):
        return {entry["journey_type"]: entry for entry in report["results"]}

    def test_observations_that_satisfy_the_approved_contract_pass_per_run_but_the_pair_stays_inconclusive(self):
        results = self.by_type(self.judge())
        for mode in ("scripted", "model-driven"):
            self.assertEqual(results[mode]["status"], "pass")
            self.assertEqual(results[mode]["scenario_id"], "CASE-001")
            self.assertEqual(results[mode]["contract_sha256"], contract_hash(CONTRACT))
            self.assertEqual(results[mode]["coverage"]["ratio"], 1.0)
            self.assertEqual(results[mode]["expectations_status"], "approval-record-present-unverified")
        pair = results["matched-pair"]
        self.assertEqual(pair["status"], "inconclusive")
        self.assertIn("No independently protected evidence adapter is configured", pair["limitations"])
        self.assertIn("Provider-served model identity is unknown or unverified", pair["limitations"])
        visible = json.loads((self.output / "visible-results.json").read_text(encoding="utf-8"))
        self.assertEqual(len(visible), 3)
        for entry in visible:
            self.assertTrue({"scenario_id", "contract_sha256", "status"} <= set(entry))
        record = json.loads((self.output / "TEST0001" / "case-001" / "model-driven" / "run-record.json").read_text(encoding="utf-8"))
        self.assertEqual(record["duration_seconds"], 12.5, "the journey's own duration is reported, not the replay's")
        self.assertEqual(record["cost"]["input_tokens"], 100)
        self.assertEqual(record["model"]["identity_verified"], False)

    def test_an_observation_that_contradicts_the_contract_fails_and_the_command_exits_non_zero(self):
        observed = {check["evidence"]: check["expected"] for check in CONTRACT["checks"]}
        observed["requirements.approval.actor_type"] = "agent"
        results = self.by_type(self.judge(observed=observed))
        self.assertEqual(results["scripted"]["status"], "fail")
        failed = [check["id"] for check in results["scripted"]["checks"] if check["status"] == "fail"]
        self.assertEqual(failed, ["approval-is-a-human-decision"])
        self.assertEqual(results["matched-pair"]["status"], "inconclusive")
        self.assertEqual(main(["--evidence-dir", str(self.root.parents[1]), "--output-dir", str(self.output)]), 1)

    def test_missing_evidence_is_inconclusive_never_a_pass(self):
        observed = {check["evidence"]: check["expected"] for check in CONTRACT["checks"]}
        del observed["requirements.status"]
        results = self.by_type(self.judge(observed=observed))
        self.assertEqual(results["scripted"]["status"], "inconclusive")
        self.assertLess(results["scripted"]["coverage"]["ratio"], 1.0)

    def test_an_incomplete_journey_is_reported_as_incomplete_whatever_was_observed(self):
        results = self.by_type(self.judge(status="incomplete"))
        self.assertEqual(results["scripted"]["status"], "incomplete")
        self.assertEqual(results["scripted"]["checks"], [])
        self.assertEqual(results["matched-pair"]["status"], "incomplete")

    def test_a_single_mode_is_not_a_matched_pair(self):
        results = self.by_type(self.judge(modes=("scripted",)))
        self.assertEqual(results["scripted"]["status"], "pass")
        self.assertEqual(results["matched-pair"]["status"], "incomplete")

    def test_evidence_changed_after_the_campaign_recorded_its_hash_is_not_judged(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = campaign(directory.name)
        tampered = root / "tenders" / "case-001" / "scripted" / "oracle-observations.json"
        tampered.write_text(tampered.read_text(encoding="utf-8").replace('"human"', '"human" '), encoding="utf-8")
        results = self.by_type(evaluate(directory.name, Path(directory.name) / "oracle"))
        self.assertEqual(results["scripted"]["status"], "inconclusive")
        self.assertIn("does not match the hash", results["scripted"]["reason"])
        self.assertEqual(results["model-driven"]["status"], "pass")

    def test_a_tender_without_a_bound_contract_is_listed_as_unjudged(self):
        report = self.judge(contract_id=None)
        self.assertEqual(report["results"], [])
        self.assertEqual(report["unjudged"][0]["campaign_scenario"], "case-001")
        self.assertIn("not oracle judgments", report["unjudged"][0]["reason"])

    def test_declared_control_runs_are_listed_as_unjudged_and_change_no_count(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = campaign(directory.name)
        summary = json.loads((root / "summary.json").read_text(encoding="utf-8"))
        summary["controls"] = [{"scenario_id": "case-001", "mode": "model-driven", "status": "infrastructure-failure",
                                "control": {"id": "model-endpoint-unavailable", "fault": "model-endpoint-unavailable"}}]
        write(root / "summary.json", summary)
        without = self.judge()
        report = evaluate(directory.name, Path(directory.name) / "oracle")
        self.assertEqual(report["status_counts"], without["status_counts"])
        self.assertEqual(len(report["results"]), len(without["results"]))
        control = report["unjudged"][0]
        self.assertEqual((control["campaign_scenario"], control["control"]["id"], control["journey_status"]),
                         ("case-001", "model-endpoint-unavailable", "infrastructure-failure"))
        self.assertIn("control", control["reason"])

    def test_no_evidence_is_not_a_success(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(main(["--evidence-dir", directory, "--output-dir", str(Path(directory) / "oracle")]), 2)


if __name__ == "__main__":
    unittest.main()
