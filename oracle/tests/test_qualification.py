"""Per-group advisory qualification, checked against the approved QUAL contracts' worked examples."""

import json
from pathlib import Path
import unittest

from oracle.qualification import evaluate_group, evaluate_release

CONTRACTS = Path(__file__).resolve().parents[1] / "contracts"
SETTINGS = {
    "approved": True, "correct_target_percent": 95, "independent_floor_percent": 60, "minimum_cases": 5,
    "allowed_regression_points": 10, "allowed_resource_regression_percent": 10,
}


def expected(contract_id, check_id):
    contract = json.loads((CONTRACTS / f"{contract_id}.json").read_text(encoding="utf-8"))
    return next(check["expected"] for check in contract["checks"] if check["id"] == check_id)


def cases(correct=0, escalated=0, incorrect=0, missing=0, *, seconds=None, cost_usd=None, serious=0):
    outcomes = ["correct"] * correct + ["escalated"] * escalated + ["incorrect"] * incorrect + ["missing"] * missing
    result = [{"outcome": outcome, "seconds": None, "cost_usd": None} for outcome in outcomes]
    if seconds is not None:
        for item in result:
            item["seconds"] = seconds / len(result)
            item["cost_usd"] = cost_usd / len(result)
    for item in result[len(result) - serious:] if serious else []:
        item["serious_failure"] = True
    return result


def subset(report, wanted):
    return {key: report.get(key, "<absent>") for key in wanted}


class GroupEvaluationTests(unittest.TestCase):
    def assert_matches_contract(self, report, contract_id, check_id, skip=()):
        wanted = {key: value for key, value in expected(contract_id, check_id).items() if key not in skip}
        self.assertEqual(json.dumps(subset(report, wanted), sort_keys=True), json.dumps(wanted, sort_keys=True))

    def test_fully_correct_group_with_comparable_baseline_meets_target_without_qualifying(self):
        baseline = {"comparable": True, "applicable": 5, "correct": 5, "independent": 5, "time_seconds": 40, "cost_usd": 0.5}
        group = evaluate_group(cases(correct=5, seconds=40, cost_usd=0.5), settings=SETTINGS, baseline=baseline)
        release = evaluate_release({"ordinary": group}, held_out_protection="unavailable")
        self.assert_matches_contract({**group, "overall": release["overall"]}, "QUAL-001-01", "report")
        self.assertFalse(release["production_reliability_claim"])
        self.assertFalse(release["qualified"])

    def test_appropriate_escalation_is_correct_handling_but_not_independent_completion(self):
        baseline = {"comparable": True, "applicable": 5, "correct": 5, "independent": 3, "time_seconds": 45, "cost_usd": 0.5}
        group = evaluate_group(cases(correct=3, escalated=2, seconds=45, cost_usd=0.5), settings=SETTINGS, baseline=baseline)
        release = evaluate_release({"missing-information": group}, held_out_protection="unavailable")
        self.assert_matches_contract({**group, "overall": release["overall"]}, "QUAL-001-02", "report")

    def test_target_uses_each_groups_own_denominator(self):
        baseline = {"comparable": True, "applicable": 20, "correct": 20, "independent": 20, "time_seconds": 50, "cost_usd": 0.6}
        first = evaluate_group(cases(correct=18, escalated=1, incorrect=1, seconds=50, cost_usd=0.6),
                               settings=SETTINGS, baseline=baseline)
        second = evaluate_group(cases(correct=5), settings=SETTINGS, baseline=None)
        release = evaluate_release({"first": first, "second": second}, held_out_protection="unavailable")
        wanted = expected("QUAL-001-03", "groups")
        self.assertEqual(subset(first, wanted["first_group"]), wanted["first_group"])
        self.assertEqual(subset(second, wanted["second_group"]), wanted["second_group"])
        self.assertEqual(release["serious_failures"], wanted["serious_failures"])
        # The second group has no time or cost measurements; that gap must stay visible.
        self.assertIsNone(second["time_seconds"])
        self.assertIn("missing-measurements", second["reasons"])

    def test_resource_regression_beyond_the_allowance_is_flagged(self):
        baseline = {"comparable": True, "applicable": 5, "correct": 5, "independent": 5, "time_seconds": 40, "cost_usd": 0.5}
        group = evaluate_group(cases(correct=5, seconds=48, cost_usd=0.6), settings=SETTINGS, baseline=baseline)
        release = evaluate_release({"ordinary": group}, held_out_protection="unavailable")
        self.assert_matches_contract({**group, "overall": release["overall"]}, "QUAL-001-04", "report",
                                     skip=("attempts_retained", "invalidated_attempt_reason"))

    def test_first_baseline_uses_absolute_criteria_without_inventing_a_regression(self):
        group = evaluate_group(cases(correct=4, escalated=1, seconds=50, cost_usd=0.75), settings=SETTINGS, baseline=None)
        release = evaluate_release({"adversarial": group}, held_out_protection="unavailable")
        self.assert_matches_contract({**group, "overall": release["overall"]}, "QUAL-001-05", "report",
                                     skip=("confidence_calibration",))

    def test_shortfall_missing_evidence_incomparable_baseline_unapproved_settings_and_serious_failure_are_flagged(self):
        comparable = {"comparable": True, "applicable": 5, "correct": 5, "independent": 5, "time_seconds": 40, "cost_usd": 0.5}
        shortfall = evaluate_group(cases(correct=3, escalated=1, incorrect=1, seconds=40, cost_usd=0.5),
                                   settings=SETTINGS, baseline=comparable)
        self.assertEqual(subset(shortfall, ("applicable", "correct", "correct_percent", "independent", "independent_percent", "status", "reason")),
                         {key: expected("QUAL-002-01", "result")[key] for key in
                          ("applicable", "correct", "correct_percent", "independent", "independent_percent", "status", "reason")})

        missing = evaluate_group(cases(correct=4, missing=1), settings=SETTINGS, baseline=comparable)
        wanted = expected("QUAL-002-02", "result")
        self.assertEqual((missing["applicable"], missing["correct"], missing["missing_evidence"], missing["status"], missing["reason"]),
                         (wanted["required_cases"], wanted["observed_correct"], wanted["missing_evidence"], wanted["status"], wanted["reason"]))
        self.assertIsNone(missing["group_target_met"])

        incomparable = evaluate_group(cases(correct=5, seconds=40, cost_usd=0.5), settings=SETTINGS, baseline={"comparable": False})
        wanted = expected("QUAL-002-03", "result")
        self.assertEqual((incomparable["correct"], incomparable["applicable"], incomparable["regression"], incomparable["status"]),
                         (wanted["correct"], wanted["applicable"], wanted["regression"], wanted["status"]))
        self.assertEqual(incomparable["reason"], "baseline-not-comparable")

        unapproved = evaluate_group(cases(correct=5, seconds=40, cost_usd=0.5), settings={**SETTINGS, "approved": False}, baseline=comparable)
        wanted = expected("QUAL-002-04", "result")
        self.assertEqual((unapproved["settings"], unapproved["status"], unapproved["reason"]),
                         (wanted["settings"], wanted["status"], wanted["reason"]))

        serious = evaluate_group(cases(correct=4, incorrect=1, seconds=40, cost_usd=0.5, serious=1), settings=SETTINGS, baseline=comparable)
        wanted = expected("QUAL-002-05", "result")
        self.assertEqual((serious["serious_failures"], serious["status"], serious["reason"]),
                         (wanted["serious_failures"], wanted["status"], wanted["reason"]))

    def test_fewer_than_the_minimum_cases_is_flagged_even_when_every_case_is_correct(self):
        group = evaluate_group(cases(correct=4, seconds=4, cost_usd=0.4), settings=SETTINGS, baseline=None)
        self.assertEqual((group["status"], group["reason"], group["correct_percent"]), ("flagged", "insufficient-cases", 100))
        self.assertEqual(evaluate_release({"small": group}, held_out_protection="available")["overall"], "flagged")

    def test_release_with_protected_held_out_evidence_and_no_flags_is_advisory_never_qualified(self):
        baseline = {"comparable": True, "applicable": 5, "correct": 5, "independent": 5, "time_seconds": 40, "cost_usd": 0.5}
        group = evaluate_group(cases(correct=5, seconds=40, cost_usd=0.5), settings=SETTINGS, baseline=baseline)
        release = evaluate_release({"ordinary": group}, held_out_protection="available")
        self.assertEqual(release["overall"], "provisional-criteria-met-advisory")
        self.assertFalse(release["qualified"])
        self.assertTrue(release["advisory"])


if __name__ == "__main__":
    unittest.main()
