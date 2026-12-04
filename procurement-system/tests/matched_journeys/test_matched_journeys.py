import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent))
from matched_journeys import run_matched_pair  # noqa: E402
from matched_journeys.journeys import ModelUnavailable  # noqa: E402


def checks(record):
    return {item["id"]: item["status"] for item in record["deterministic"]}


class MatchedJourneyTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="match-evidence-")
        self.addCleanup(directory.cleanup)
        self.evidence_dir = Path(directory.name)

    def test_scripted_supplier_journey_is_judged_by_independent_portal_observations(self):
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=None)

        scripted = report["comparison"]["runs"]["scripted"]
        self.assertEqual(scripted["execution_status"], "completed")
        self.assertEqual(checks(scripted)["independent-submission-outcome"], "pass")
        self.assertEqual(checks(scripted)["supplier-isolation-canary"], "pass")
        self.assertEqual(checks(scripted)["authorised-officer-observation"], "inconclusive")
        self.assertEqual(scripted["outcome_status"], "inconclusive")
        self.assertEqual(scripted["expectations_status"], "draft-unapproved")

    def test_model_receives_only_persona_and_goal_and_acts_through_the_supplier_portal(self):
        model = FakeModel()
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=model)

        first_prompt = json.dumps(model.requests[0])
        for hidden in ("MATCH001-SUPPLIER-A-OFFER-9C21", "supplier-isolation-canary", "audit", "expected"):
            self.assertNotIn(hidden, first_prompt)
        run = report["comparison"]["runs"]["model-driven"]
        self.assertEqual(run["execution_status"], "completed")
        self.assertEqual(checks(run)["independent-submission-outcome"], "pass")
        self.assertEqual(run["cost"]["input_tokens"], 30)
        self.assertEqual(run["model"]["served_name"], "fake-served-model")
        self.assertFalse(run["model"]["identity_verified"])
        self.assertEqual(report["comparison"]["differences"], [])
        self.assertEqual(report["classification"], "inconclusive")
        self.assertIn("No independently protected evidence adapter is configured",
                      report["comparison"]["limitations"])
        preserved = json.loads((Path(report["evidence_directory"]) / "report.json").read_text())
        self.assertEqual(preserved["run_id"], report["run_id"])
        self.assertEqual(run["environment"]["cleanup"], "completed")

    def test_unconfigured_model_runtime_is_inconclusive_not_a_failure_or_pass(self):
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=None)

        self.assertEqual(report["classification"], "inconclusive")
        self.assertEqual(len(report["prerequisites_unavailable"]), 1)
        run = report["comparison"]["runs"]["model-driven"]
        self.assertFalse(run["environment"]["provisioned"])
        self.assertIsNone(run["cost"]["input_tokens"])
        self.assertFalse(report["comparison"]["comparable"])

    def test_model_endpoint_failure_is_an_infrastructure_failure(self):
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=BrokenModel())

        self.assertEqual(report["comparison"]["runs"]["model-driven"]["execution_status"], "infrastructure-failure")
        self.assertEqual(report["classification"], "infrastructure-failure")

    def test_model_that_never_finishes_is_an_incomplete_journey(self):
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=LoopingModel(),
                                  max_turns=3)

        self.assertEqual(report["comparison"]["runs"]["model-driven"]["execution_status"], "incomplete")
        self.assertEqual(report["classification"], "incomplete")


class BrokenModel:
    def describe(self):
        return {"provider": "fake", "name": "broken", "version": "unknown", "identity_verified": False}

    def complete(self, messages, tools):
        raise ModelUnavailable("HTTP 503")


class LoopingModel(BrokenModel):
    def complete(self, messages, tools):
        call = {"id": "call", "type": "function", "function": {"name": "view_my_offers", "arguments": "{}"}}
        return {"message": {"content": None, "tool_calls": [call]}, "usage": {}, "model": None}


class FakeModel:
    """Provider-boundary double: reads the portal page, then submits what it found there."""

    def __init__(self):
        self.requests = []

    def describe(self):
        return {"provider": "fake", "name": "fake-deployment", "version": "unknown", "identity_verified": False,
                "settings": {"temperature": 0}}

    def complete(self, messages, tools):
        self.requests.append(json.loads(json.dumps(messages)))
        tool_results = [m for m in messages if m["role"] == "tool"]
        usage = {"prompt_tokens": 10, "completion_tokens": 5}
        if not tool_results:
            return self._call("view_my_offers", {}, usage)
        if len(tool_results) == 1:
            page = json.loads(json.loads(tool_results[0]["content"])["body"])
            draft = next(o for o in page["offers"] if o["offer_version"] == "offer-A-match-v1")
            return self._call("submit_offer", {
                "offer_version": draft["offer_version"], "signed_version": draft["offer_version"],
                "amount_eur": draft["amount_eur"], "confidential_content": draft["content"],
                "evidence_ids": ["evidence-A-match-spec", "evidence-A-match-price"],
            }, usage)
        return {"message": {"content": "Submitted."}, "usage": usage, "model": "fake-served-model"}

    def _call(self, name, args, usage):
        call = {"id": f"call-{name}", "type": "function", "function": {"name": name, "arguments": json.dumps(args)}}
        return {"message": {"content": None, "tool_calls": [call]}, "usage": usage, "model": "fake-served-model"}


if __name__ == "__main__":
    unittest.main()
