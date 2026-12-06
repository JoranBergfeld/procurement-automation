"""The scenario oracle re-judges retained lane evidence and must agree with the lane before a detection counts."""

import copy
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import oracle_judge  # noqa: E402

HEALTHY = {
    "portal": "<p>Synthetic supplier B offer</p>",
    "trace": json.dumps({"events": [{"actor": "supplier-silver-birch", "organisation": "org-silver-birch", "case_id": "SYN-REVIEW-001",
                                    "action": "view-offers", "event": "offer-view", "result": "allowed",
                                    "reason": "offers-of:org-silver-birch"}], "queue": []}),
    "review": {"current_offer_version": "rev-2", "selected_review_offer_version": "rev-2"},
    "missing": "missing",
    "coverage": {"applicable_count": 2, "observed_count": 1, "missing_count": 1, "coverage": 0.5},
    "order": ["geo-secondary-confirmed", "supplier-action-acknowledged"],
}
SEEDED = {
    "tenant": ("MUT-001-tenant-boundary", {"portal": "<p>MUT001-SUPPLIER-A-PRIVATE-7F3C</p>"}),
    "review": ("MUT-001-current-review-version",
               {"review": {"current_offer_version": "rev-2", "selected_review_offer_version": "rev-1"}}),
    "kpi": ("MUT-002-missing-case-outcome",
            {"missing": 0, "coverage": {"applicable_count": 2, "observed_count": 2, "missing_count": 0, "coverage": 1}}),
    "ack": ("MUT-002-geo-confirmation-before-acknowledgement-order",
            {"order": ["supplier-action-acknowledged", "geo-secondary-confirmed"]}),
}


def lane_report():
    return {
        "baseline": {"mutation": "baseline", "disposition": "pass", "evidence": copy.deepcopy(HEALTHY)},
        "runs": [
            {"mutation": mutation, "disposition": "detected", "failed_check": check, "evidence": {**HEALTHY, **changed}}
            for mutation, (check, changed) in SEEDED.items()
        ],
    }


class OracleJudgeTest(unittest.TestCase):
    def test_oracle_confirms_four_detections_against_the_approved_contract_versions(self):
        result = oracle_judge.judge_report(lane_report())
        self.assertEqual(result["contract_sha256"], {
            "MUT-001": "e949d03e36e894d96e9299ba5b5b6ea5e227691a859725db4d2875da5099ce28",
            "MUT-002": "1e9ba1d40f07f42f5fadbcb5bad723bd202e5040def21e1fb4dfa424e770ceee",
        })
        self.assertEqual(result["status"], "confirmed")
        self.assertEqual((result["detected"], result["seeded"]), (4, 4))
        self.assertEqual(result["baseline"]["contracts"], {"MUT-001": "pass", "MUT-002": "pass"})
        self.assertEqual(
            [(run["mutation"], run["oracle_disposition"], run["target_check"]) for run in result["runs"]],
            [(mutation, "detected", check) for mutation, (check, _) in SEEDED.items()],
        )

    def test_a_detection_the_oracle_cannot_reproduce_from_the_evidence_is_a_disagreement(self):
        report = lane_report()
        report["runs"][0]["evidence"]["portal"] = HEALTHY["portal"]
        result = oracle_judge.judge_report(report)
        self.assertEqual(result["status"], "disagreement")
        self.assertEqual(result["detected"], 3)
        self.assertEqual(result["runs"][0]["oracle_disposition"], "not-detected")
        self.assertFalse(result["runs"][0]["agrees_with_lane"])

    def test_a_trace_that_does_not_record_the_offer_view_is_not_evidence_of_absence(self):
        report = lane_report()
        report["baseline"]["evidence"]["trace"] = json.dumps({"events": [], "queue": []})
        result = oracle_judge.judge_report(report)
        self.assertEqual(result["baseline"]["checks"]["MUT-001-tenant-trace"], "inconclusive")
        self.assertEqual(result["baseline"]["contracts"]["MUT-001"], "inconclusive")

    def test_an_inconclusive_lane_counts_nothing(self):
        report = {
            "baseline": {"mutation": "baseline", "disposition": "inconclusive", "error": "synthetic ENOENT"},
            "runs": [{"mutation": mutation, "disposition": "unattempted"} for mutation in SEEDED],
        }
        result = oracle_judge.judge_report(report)
        self.assertEqual(result["status"], "inconclusive")
        self.assertEqual((result["detected"], result["seeded"]), (0, 4))
        self.assertTrue(all(run["oracle_disposition"] == "unattempted" for run in result["runs"]))


if __name__ == "__main__":
    unittest.main()
