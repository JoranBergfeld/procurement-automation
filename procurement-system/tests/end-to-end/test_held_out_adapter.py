"""The held-out adapter drives the officer workspace and reads evidence only through the audit export."""

import importlib.util
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from oracle import InfrastructureFailure  # noqa: E402

_spec = importlib.util.spec_from_file_location("held_out_adapter", Path(__file__).with_name("held_out_adapter.py"))
adapter = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(adapter)

CONTEXT = {"reference": "CASE-001-SYNTHETIC", "auditor": "auditor-case-001"}
CREATE = {"path": "/cases", "identity": "officer-case-001",
          "form": {"reference": "CASE-001-SYNTHETIC", "need": "7 synthetic adapter-test items", "quantity": "5"}}


class HeldOutAdapterTests(unittest.TestCase):
    def test_actor_steps_become_observable_only_through_the_audit_export(self):
        with adapter.open_journey("CASE-001", {"setup": [], "context": CONTEXT}, {"target_url": None}) as journey:
            self.assertIsNone(journey.observe("audit-export", "case.creation.reference"))
            journey.actor("officer-portal", [CREATE])
            self.assertEqual(journey.observe("audit-export", "case.creation.reference"), "CASE-001-SYNTHETIC")
            self.assertEqual(journey.observe("audit-export", "requirements.status"), "draft")
            self.assertIsNone(journey.observe("audit-export", "requirements.no.such.field"))
            self.assertIsNone(journey.observe("officer-portal", "case.creation.reference"))

    def test_setup_steps_prepare_the_fixture_before_the_actor_runs(self):
        with adapter.open_journey("CASE-001", {"setup": [CREATE], "context": CONTEXT}, {}) as journey:
            self.assertEqual(journey.observe("audit-export", "case.creation.actor_id"), "officer-case-001")

    def test_unsupported_scenario_missing_context_and_unreachable_target_are_infrastructure_failures(self):
        for base_scenario, journey, config in (
            ("AWARD-001", {"setup": [], "context": CONTEXT}, {}),
            ("CASE-001", {"setup": [], "context": {}}, {}),
            ("CASE-001", {"setup": [CREATE], "context": CONTEXT}, {"target_url": "http://127.0.0.1:1"}),
        ):
            with self.assertRaises(InfrastructureFailure):
                with adapter.open_journey(base_scenario, journey, config):
                    pass


if __name__ == "__main__":
    unittest.main()
