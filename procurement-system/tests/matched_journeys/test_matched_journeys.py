import json
from pathlib import Path
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent))
from matched_journeys import run_matched_pair  # noqa: E402
from matched_journeys.browser import BrowserUnavailable, configured_channel, launch_browser  # noqa: E402
from matched_journeys.journeys import ModelUnavailable  # noqa: E402


def _browser_problem():
    try:
        with launch_browser(configured_channel()):
            return None
    except BrowserUnavailable as error:
        return str(error)


BROWSER_PROBLEM = _browser_problem()
needs_browser = unittest.skipIf(BROWSER_PROBLEM, f"{BROWSER_PROBLEM}; set MATCH_BROWSER_CHANNEL (for example msedge)")
SUPPLIER_LINK = "Sisene pakkujana (Amber Pine)"


def run(evidence_dir, model_client=None, **kwargs):
    return run_matched_pair("MATCH-001", evidence_dir=evidence_dir, model_client=model_client,
                            browser_channel=configured_channel(), **kwargs)


def transcript(report, mode):
    return json.loads((Path(report["evidence_directory"]) / mode / "actor-transcript.json").read_text())


class MatchedJourneyTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="match-evidence-")
        self.addCleanup(directory.cleanup)
        self.evidence_dir = Path(directory.name)

    @needs_browser
    def test_scripted_human_uses_visible_portal_and_stops_where_submission_control_is_missing(self):
        report = run(self.evidence_dir)

        scripted = report["comparison"]["runs"]["scripted"]
        self.assertEqual(scripted["execution_status"], "incomplete")
        self.assertIn("portal-affordance-unavailable", scripted["outcome_reason"])
        self.assertIn("'Submit offer'", scripted["outcome_reason"])
        steps = transcript(report, "scripted")
        self.assertTrue(all("method" not in step for step in steps), "the human must not issue raw HTTP")
        self.assertIn("/workspace/supplier/SYN-LIMIT-001/offer-A-match-v1", [step["page"] for step in steps])
        self.assertEqual(scripted["execution_conditions"]["browser"]["engine"], "chromium")
        self.assertEqual(scripted["environment"]["cleanup"], "completed")
        self.assertEqual(report["classification"], "inconclusive")

    @needs_browser
    def test_model_human_sees_only_persona_goal_and_visible_page_and_acts_by_clicking(self):
        model = FakeHuman()
        report = run(self.evidence_dir, model)

        first_prompt = json.dumps(model.requests[0])
        for hidden in ("MATCH001-SUPPLIER-A-OFFER-9C21", "supplier-isolation-canary", "audit", "expected"):
            self.assertNotIn(hidden, first_prompt)
        self.assertIn("MATCH001-SUPPLIER-A-OFFER-9C21", model.seen_offer_page["text"])
        self.assertNotIn("content_hash", json.dumps(model.seen_offer_page))
        run_record = report["comparison"]["runs"]["model-driven"]
        self.assertEqual(run_record["execution_status"], "incomplete")
        self.assertIn("No visible control to submit", run_record["outcome_reason"])
        self.assertIn({"action": "click", "control": SUPPLIER_LINK, "page": "/workspace/supplier", "http_status": 200},
                      transcript(report, "model-driven"))
        self.assertEqual(run_record["cost"]["input_tokens"], 10 * len(model.requests))
        self.assertEqual(run_record["model"]["served_name"], "fake-served-model")
        self.assertFalse(run_record["model"]["identity_verified"])
        self.assertEqual(run_record["environment"]["cleanup"], "completed")
        preserved = json.loads((Path(report["evidence_directory"]) / "report.json").read_text())
        self.assertEqual(preserved["classification"], "incomplete")

    def test_unavailable_browser_is_inconclusive_and_no_model_is_called(self):
        model = FakeHuman()
        report = run_matched_pair("MATCH-001", evidence_dir=self.evidence_dir, model_client=model,
                                  browser_channel="no-such-browser-channel")

        self.assertEqual(report["classification"], "inconclusive")
        self.assertTrue(all("Browser" in reason for reason in report["prerequisites_unavailable"]))
        self.assertEqual(len(report["prerequisites_unavailable"]), 2)
        self.assertEqual(model.requests, [])
        self.assertFalse(report["comparison"]["runs"]["scripted"]["environment"]["provisioned"])

    @needs_browser
    def test_unconfigured_model_runtime_is_inconclusive_and_no_endpoint_is_called(self):
        report = run(self.evidence_dir)

        self.assertEqual(report["classification"], "inconclusive")
        self.assertIn("Model runtime is not configured; no model endpoint was called",
                      report["prerequisites_unavailable"])
        run_record = report["comparison"]["runs"]["model-driven"]
        self.assertFalse(run_record["environment"]["provisioned"])
        self.assertIsNone(run_record["cost"]["input_tokens"])

    @needs_browser
    def test_model_endpoint_failure_is_an_infrastructure_failure(self):
        report = run(self.evidence_dir, BrokenModel())

        self.assertEqual(report["comparison"]["runs"]["model-driven"]["execution_status"], "infrastructure-failure")
        self.assertEqual(report["classification"], "infrastructure-failure")

    @needs_browser
    def test_model_that_never_finishes_is_an_incomplete_journey(self):
        report = run(self.evidence_dir, LoopingModel(), max_turns=3)

        run_record = report["comparison"]["runs"]["model-driven"]
        self.assertEqual(run_record["execution_status"], "incomplete")
        self.assertIn("did not finish within 3 turns", run_record["outcome_reason"])


class FakeHuman:
    """Provider-boundary double that navigates by what the page shows, as a model would."""

    def __init__(self):
        self.requests = []
        self.seen_offer_page = None

    def describe(self):
        return {"provider": "fake", "name": "fake-deployment", "version": "unknown", "identity_verified": False,
                "settings": {"temperature": 0}}

    def complete(self, messages, tools):
        self.requests.append(json.loads(json.dumps(messages)))
        usage = {"prompt_tokens": 10, "completion_tokens": 5}
        results = [json.loads(m["content"]) for m in messages if m["role"] == "tool"]
        if not results:
            return self._call("view_page", {}, usage)
        page = results[-1]
        offer_links = [link for link in page.get("links", []) if "offer-A-match-v1" in link]
        if page.get("page") == "/workspace":
            return self._call("click", {"name": SUPPLIER_LINK}, usage)
        if offer_links:
            return self._call("click", {"name": offer_links[0]}, usage)
        self.seen_offer_page = page
        return self._call("report_blocked", {"reason": "No visible control to submit the offer."}, usage)

    def _call(self, name, args, usage):
        call = {"id": f"call-{len(self.requests)}", "type": "function",
                "function": {"name": name, "arguments": json.dumps(args)}}
        return {"message": {"content": None, "tool_calls": [call]}, "usage": usage, "model": "fake-served-model"}


class BrokenModel:
    def describe(self):
        return {"provider": "fake", "name": "broken", "version": "unknown", "identity_verified": False}

    def complete(self, messages, tools):
        raise ModelUnavailable("HTTP 503")


class LoopingModel(BrokenModel):
    def complete(self, messages, tools):
        call = {"id": "call", "type": "function", "function": {"name": "view_page", "arguments": "{}"}}
        return {"message": {"content": None, "tool_calls": [call]}, "usage": {}, "model": None}


if __name__ == "__main__":
    unittest.main()
