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


def pair_contract():
    value = contract()
    value["checks"].append(
        {"id": "comparison-record", "kind": "required", "severity": "serious",
         "surface": "audit-export", "evidence": "comparison record ties both runs",
         "operator": "equals", "expected": True}
    )
    return value


def approval_for(value):
    return {"approver": "fictional-reviewer", "contract_sha256": contract_hash(value)}


def configured(**updates):
    return metadata(
        adapter_status="configured",
        evidence_adapter_status="configured",
        model_runtime_status="configured",
        model={"provider": "p", "name": "m", "version": "1", "identity_verified": True},
        **updates,
    )


def per_run_observer(calls=None):
    def observe(surface, evidence):
        if calls is not None:
            calls.append(evidence)
        return True if evidence == "submission" else "clean"
    return observe


def pair_runs(value=None, *, scripted_pair_checks=("comparison-record",),
              model_pair_checks=("comparison-record",), scripted_metadata=None):
    value = value or pair_contract()
    scripted = run_matched_journey(
        value, mode="scripted", journey={"steps": ["submit"]},
        actor=lambda *_: {"job_exit_code": 0}, observe=per_run_observer(),
        metadata=scripted_metadata or configured(), approval=approval_for(value),
        pair_checks=scripted_pair_checks,
    )
    model = run_matched_journey(
        value, mode="model-driven",
        journey={"persona": "Fictional supplier", "goal": "Submit my offer"},
        actor=lambda *_: {"job_exit_code": 0}, observe=per_run_observer(),
        metadata=configured(), approval=approval_for(value),
        pair_checks=model_pair_checks,
    )
    return scripted, model


class PairObservationTests(unittest.TestCase):
    def test_pair_checks_are_not_observed_per_run_and_cannot_pass_a_single_run(self):
        calls = []
        value = pair_contract()
        result = run_matched_journey(
            value, mode="scripted", journey={"steps": ["submit"]},
            actor=lambda *_: {"job_exit_code": 0}, observe=per_run_observer(calls),
            metadata=configured(), approval=approval_for(value),
            pair_checks=["comparison-record"],
        )

        self.assertNotIn("comparison record ties both runs", calls)
        self.assertEqual(result["pair_checks"], ["comparison-record"])
        self.assertEqual(result["outcome_status"], "pending-pair-checks")
        self.assertEqual(result["coverage"], {"checks": 2, "total": 3, "ratio": 2 / 3})
        pair_entry = result["independent_evidence"][2]
        self.assertEqual((pair_entry["scope"], pair_entry["available"]), ("pair", False))
        self.assertTrue(result["run_id"])

    def test_pair_observation_with_matching_provenance_completes_a_passing_pair(self):
        scripted, model = pair_runs()
        seen = []

        def observe_pair(surface, evidence, pair):
            seen.append((surface, evidence, pair))
            return {"value": True, "pair": dict(pair), "reference": "export://pair/1"}

        report = compare_runs(scripted, model, observe_pair=observe_pair)

        self.assertEqual(seen[0][:2], ("audit-export", "comparison record ties both runs"))
        self.assertEqual(seen[0][2]["scripted_run_id"], scripted["run_id"])
        self.assertEqual(seen[0][2]["model_driven_run_id"], model["run_id"])
        self.assertEqual(seen[0][2]["contract_sha256"], scripted["contract_sha256"])
        self.assertEqual(report["status"], "pass")
        self.assertEqual(report["pair_checks"][0]["status"], "pass")
        self.assertEqual(
            report["pair_evidence"],
            [{"check_id": "comparison-record", "surface": "audit-export",
              "evidence": "comparison record ties both runs", "available": True,
              "provenance": "matched", "reference": "export://pair/1"}],
        )
        self.assertEqual(scripted["outcome_status"], "pending-pair-checks")

    def test_missing_pair_observer_or_observation_is_inconclusive(self):
        scripted, model = pair_runs()
        for observe_pair in (None, lambda *_: None):
            report = compare_runs(scripted, model, observe_pair=observe_pair)
            self.assertEqual(report["status"], "inconclusive")
            self.assertEqual(report["pair_checks"][0]["status"], "inconclusive")
            self.assertFalse(report["pair_evidence"][0]["available"])

    def test_observation_without_or_with_wrong_pair_provenance_is_rejected(self):
        scripted, model = pair_runs()
        other_scripted, _ = pair_runs()
        for returned, provenance in (
            (True, "missing"),
            ({"value": True, "reference": "export://x"}, "missing"),
            ({"value": True, "pair": {"scripted_run_id": other_scripted["run_id"]}},
             "mismatched"),
        ):
            report = compare_runs(scripted, model, observe_pair=lambda *_, r=returned: r)
            self.assertEqual(report["status"], "inconclusive")
            self.assertEqual(report["pair_evidence"][0]["provenance"], provenance)
            self.assertIsNone(report["pair_evidence"][0]["reference"])

    def test_unmatched_runs_are_never_pair_observed(self):
        observed = []

        def observe_pair(_surface, _evidence, pair):
            observed.append(pair)
            return {"value": True, "pair": pair}

        cases = (
            (pair_runs(model_pair_checks=()), "not-comparable"),
            (pair_runs(scripted_metadata=configured(policy_version="policy-2")),
             "not-comparable"),
            (tuple(reversed(pair_runs())), "not-comparable"),
        )
        for (first, second), expected in cases:
            report = compare_runs(first, second, observe_pair=observe_pair)
            self.assertEqual(report["status"], expected)
            self.assertFalse(report["comparable"])
            self.assertEqual(report["pair_checks"][0]["status"], "inconclusive")
        self.assertEqual(observed, [])

    def test_incomplete_run_is_not_pair_observed(self):
        value = pair_contract()
        scripted, model = pair_runs(value)
        incomplete = run_matched_journey(
            value, mode="scripted", journey={"steps": ["submit"]},
            actor=lambda *_: (_ for _ in ()).throw(JourneyIncomplete("stopped")),
            observe=per_run_observer(), metadata=configured(),
            approval=approval_for(value), pair_checks=["comparison-record"],
        )
        report = compare_runs(incomplete, model, observe_pair=lambda *_: self.fail("observed"))
        self.assertEqual(report["status"], "incomplete")

    def test_failed_pair_check_fails_the_pair(self):
        scripted, model = pair_runs()
        report = compare_runs(
            scripted, model,
            observe_pair=lambda _s, _e, pair: {"value": False, "pair": pair},
        )
        self.assertEqual(report["status"], "fail")
        self.assertEqual(report["pair_checks"][0]["status"], "fail")

    def test_pair_observer_infrastructure_failure_is_distinct(self):
        scripted, model = pair_runs()

        def observe_pair(*_):
            raise InfrastructureFailure("audit export unavailable")

        report = compare_runs(scripted, model, observe_pair=observe_pair)
        self.assertEqual(report["status"], "infrastructure-failure")
        self.assertFalse(report["pair_evidence"][0]["available"])

    def test_unknown_pair_check_id_is_rejected(self):
        with self.assertRaises(ValueError):
            pair_runs(scripted_pair_checks=("not-a-check",))


if __name__ == "__main__":
    unittest.main()
