"""Oracle-custody fixture inputs hold only facts stated in their contract's actors and fixtures."""

import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]


def strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from strings(item)


class Deploy002ControlledExerciseTests(unittest.TestCase):
    def setUp(self):
        self.exercise = json.loads((ROOT / "fixtures/DEPLOY-002/controlled-exercise.json").read_text(encoding="utf-8"))
        self.contract = json.loads((ROOT / "contracts/DEPLOY-002.json").read_text(encoding="utf-8"))
        self.stated = " ".join([actor["id"] + " " + actor["description"] for actor in self.contract["actors"]]
                               + [fixture["description"] for fixture in self.contract["fixtures"]])

    def test_every_input_is_a_fact_stated_in_the_contracts_actors_or_fixtures(self):
        clock = self.exercise["clock"]
        # The contract is silent on when the exercise opens and when approval is recorded; those two are the author's.
        chosen = {clock["opened_at"], clock["approval_at"]}
        # Structural words of the input format itself, not facts about the exercise.
        structural = {self.exercise["format"], self.exercise["environment"], self.exercise["recovery_point_evidence_for_other_records"]}
        for value in set(strings(self.exercise)) - chosen - structural:
            self.assertIn(value, self.stated, value)
        self.assertIn("qualification exercise", self.stated)
        self.assertIn("cannot be established", self.stated)
        self.assertEqual(self.exercise["recovery_point_evidence_for_other_records"], "unavailable")

    def test_it_states_events_only_and_no_conclusion_the_product_must_derive(self):
        self.assertEqual(sorted(self.exercise), ["authorised_operators", "business_owner", "clock", "environment", "exercise",
                                                 "format", "recovery_point_evidence_for_other_records", "regions", "seeded_submission"])
        self.assertEqual(sorted(self.exercise["clock"]), ["approval_at", "failover_initiated_at", "opened_at", "outage_at",
                                                          "workflow_restored_at"])
        text = json.dumps(self.exercise)
        for derived in ("245", "240", "unmet", "restored-with-evidence-gap", "unknown", "unverified", "status", "outcome"):
            self.assertNotIn(derived, text)

    def test_the_schedule_is_ordered_and_the_authors_instants_precede_the_outage(self):
        clock = self.exercise["clock"]
        order = [clock[key] for key in ("opened_at", "approval_at", "outage_at", "failover_initiated_at", "workflow_restored_at")]
        self.assertEqual(order, sorted(order))
        self.assertLess(clock["approval_at"], clock["outage_at"])


if __name__ == "__main__":
    unittest.main()
