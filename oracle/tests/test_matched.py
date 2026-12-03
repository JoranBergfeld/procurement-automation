import unittest

from oracle import InfrastructureFailure, JourneyIncomplete, contract_hash
from oracle.matched import compare_runs, run_matched_journey


def contract():
    return {
        "id": "MATCH-001",
        "intent": "Submit a synthetic supplier offer",
        "scenario_group": "matched-journey-comparability",
        "risk": "false confidence",
        "stories": [56, 58, 59, 60],
        "decisions": ["https://example.test/decision"],
        "actors": [{"id": "supplier-a", "description": "Fictional supplier"}],
        "fixtures": [{"id": "offer-a", "description": "Synthetic offer"}],
        "actor_surface": "supplier-portal",
        "checks": [
            {"id": "submitted", "kind": "required", "severity": "serious",
             "surface": "audit-export", "evidence": "submission",
             "operator": "equals", "expected": True},
            {"id": "isolation", "kind": "forbidden", "severity": "serious",
             "surface": "supplier-portal", "evidence": "supplier-b",
             "operator": "contains", "expected": "offer-canary"},
        ],
    }


def metadata(**updates):
    value = {
        "environment_profile": "local-synthetic",
        "application_version": "app-1",
        "policy_version": "policy-1",
        "input_profile": "same-goal-v1",
        "evidence_requirements": ["submission", "supplier-b"],
        "execution_conditions": {"browser": "chromium"},
        "cost": {"currency": "EUR", "amount": None, "input_tokens": None, "output_tokens": None},
    }
    value.update(updates)
    return value


class MatchedRunTests(unittest.TestCase):
    def test_model_receives_goal_only_and_successful_job_needs_independent_evidence(self):
        seen = []

        def actor(surface, persona, goal):
            seen.append((surface, persona, goal))
            return {"job_exit_code": 0, "asserted_outcome": True}

        result = run_matched_journey(
            contract(),
            mode="model-driven",
            journey={"persona": "Fictional Supplier A", "goal": "Submit my offer"},
            actor=actor,
            observe=lambda surface, evidence: None,
            metadata=metadata(model={"provider": "unknown", "model": "unconfigured"}),
        )

        self.assertEqual(seen, [("supplier-portal", "Fictional Supplier A", "Submit my offer")])
        self.assertEqual(result["execution_status"], "completed")
        self.assertEqual(result["job_exit_code"], 0)
        self.assertEqual(result["outcome_status"], "inconclusive")
        self.assertEqual(result["expectations_status"], "draft-unapproved")
        self.assertEqual(result["coverage"], {"checks": 0, "total": 2, "ratio": 0.0})
        self.assertNotIn("asserted_outcome", result)
        self.assertEqual(
            [item["available"] for item in result["independent_evidence"]],
            [False, False],
        )

    def test_unapproved_contract_cannot_pass_even_when_job_and_draft_checks_succeed(self):
        result = run_matched_journey(
            contract(),
            mode="scripted",
            journey={"steps": ["submit"]},
            actor=lambda *_: {"job_exit_code": 0, "asserted_outcome": True},
            observe=lambda _surface, evidence: (
                True if evidence == "submission" else "clean"
            ),
            metadata=metadata(),
        )

        self.assertEqual(result["job_exit_code"], 0)
        self.assertEqual(result["exploratory_assessment"], "pass")
        self.assertEqual(result["outcome_status"], "inconclusive")
        self.assertEqual(result["coverage"], {"checks": 2, "total": 2, "ratio": 1.0})
        self.assertIn("compute_seconds", result["cost"])
        self.assertGreaterEqual(result["duration_seconds"], 0)
        self.assertEqual(
            [item["available"] for item in result["independent_evidence"]],
            [True, True],
        )

    def test_incomplete_and_infrastructure_runs_remain_distinct(self):
        for error, expected in (
            (JourneyIncomplete("actor stopped"), "incomplete"),
            (InfrastructureFailure("browser unavailable"), "infrastructure-failure"),
        ):
            result = run_matched_journey(
                contract(), mode="scripted", journey={"steps": ["submit"]},
                actor=lambda *_args, error=error: (_ for _ in ()).throw(error),
                observe=lambda *_: True, metadata=metadata(),
            )
            self.assertEqual(result["execution_status"], expected)
            self.assertNotEqual(result["outcome_status"], "pass")

    def test_infrastructure_failure_preserves_coverage_collected_before_failure(self):
        def observe(_surface, evidence):
            if evidence == "submission":
                return True
            raise InfrastructureFailure("audit export unavailable")

        result = run_matched_journey(
            contract(), mode="scripted", journey={"steps": ["submit"]},
            actor=lambda *_: {"job_exit_code": 0},
            observe=observe, metadata=metadata(),
        )

        self.assertEqual(result["execution_status"], "infrastructure-failure")
        self.assertEqual(result["coverage"], {"checks": 1, "total": 2, "ratio": 0.5})
        self.assertEqual(result["deterministic"][0]["status"], "pass")
        self.assertEqual(result["outcome_status"], "infrastructure-failure")

    def test_incompatible_versions_are_not_comparable(self):
        scripted = run_matched_journey(
            contract(), mode="scripted", journey={"steps": ["submit"]},
            actor=lambda *_: {"job_exit_code": 0},
            observe=lambda *_: True, metadata=metadata(),
        )
        model = run_matched_journey(
            contract(), mode="model-driven",
            journey={"persona": "Fictional supplier", "goal": "Submit my offer"},
            actor=lambda *_: {"job_exit_code": 0},
            observe=lambda *_: True,
            metadata=metadata(application_version="app-2"),
        )

        report = compare_runs(scripted, model)
        self.assertEqual(report["status"], "not-comparable")
        self.assertIn("application_version", report["differences"])
        self.assertFalse(report["comparable"])

    def test_matching_unapproved_runs_are_inconclusive_and_preserve_missing_adapters(self):
        scripted = run_matched_journey(
            contract(), mode="scripted", journey={"steps": ["submit"]},
            actor=lambda *_: {"job_exit_code": 0},
            observe=lambda *_: None, metadata=metadata(),
        )
        model = run_matched_journey(
            contract(), mode="model-driven",
            journey={"persona": "Fictional supplier", "goal": "Submit my offer"},
            actor=lambda *_: {"job_exit_code": 0},
            observe=lambda *_: None, metadata=metadata(),
        )

        report = compare_runs(scripted, model)
        self.assertEqual(report["status"], "inconclusive")
        self.assertTrue(any("model/runtime adapter" in item for item in report["limitations"]))
        self.assertEqual(report["execution_differences"][0]["field"], "model")
        self.assertEqual(report["execution_differences"][0]["scripted"], None)


if __name__ == "__main__":
    unittest.main()
