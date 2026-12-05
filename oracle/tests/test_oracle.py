import unittest

from oracle import InfrastructureFailure, contract_hash, run_model_driven, run_scripted


class OracleTests(unittest.TestCase):
    def test_two_required_checks_cannot_expect_different_values_for_one_observation(self):
        def contract(second_evidence, second_expected, second_kind="required"):
            return {
                "id": "rev-900", "intent": "Sign", "scenario_group": "revisions", "risk": "binding", "stories": [1],
                "decisions": ["https://example.test/decision"],
                "actors": [{"id": "a", "description": "Fictional supplier"}],
                "fixtures": [{"id": "f", "description": "Synthetic offer"}], "actor_surface": "supplier-portal",
                "checks": [
                    {"id": "first", "kind": "required", "severity": "serious", "surface": "audit-export",
                     "evidence": "signed version", "operator": "equals", "expected": "offer-v2"},
                    {"id": "second", "kind": second_kind, "severity": "serious", "surface": "audit-export",
                     "evidence": second_evidence, "operator": "equals", "expected": second_expected},
                ],
            }

        def run(item):
            return run_scripted(item, {"steps": []}, lambda *_: None, lambda *_: "offer-v2",
                                approval={"contract_sha256": contract_hash(item), "approver": "maintainer"})["status"]

        with self.assertRaisesRegex(ValueError, "Conflicting required expectations"):
            run(contract("signed version", "offer-v3"))
        # The same expectation twice, a required and a forbidden value, or separately named evidence are all satisfiable.
        self.assertEqual(run(contract("signed version", "offer-v2")), "pass")
        self.assertEqual(run(contract("signed version", "offer-v1", "forbidden")), "pass")
        self.assertEqual(run(contract("signed version of the second action", "offer-v3")), "fail")
    def test_numerically_equal_values_match_whatever_their_json_spelling(self):
        def run(expected, actual, kind="required"):
            contract = {
                "id": "kpi-900", "intent": "Report", "scenario_group": "reporting", "risk": "misreport", "stories": [1],
                "decisions": ["https://example.test/decision"],
                "actors": [{"id": "a", "description": "Fictional officer"}],
                "fixtures": [{"id": "f", "description": "Synthetic rollup"}], "actor_surface": "officer-portal",
                "checks": [{"id": "value", "kind": kind, "severity": "serious", "surface": "kpi-view",
                            "evidence": "rollup", "operator": "equals", "expected": expected}],
            }
            return run_scripted(contract, {"steps": []}, lambda *_: None, lambda *_: actual,
                                approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"})["status"]

        self.assertEqual(run(78.0, 78), "pass")
        self.assertEqual(run({"coverage": 1.0, "rows": [0.0, 2.5]}, {"coverage": 1, "rows": [0, 2.5]}), "pass")
        self.assertEqual(run(0.0, 0, kind="forbidden"), "fail")
        self.assertEqual(run(78.0, 78.5), "fail")
        # Equality stays strict across types: text is not a number and a boolean is not 1 or 0.
        self.assertEqual(run(78, "78"), "fail")
        self.assertEqual(run(1, True), "fail")
        self.assertEqual(run(True, 1.0), "fail")
        self.assertEqual(run(False, 0, kind="forbidden"), "pass")
    def test_duplicate_fixture_canaries_are_rejected(self):
        contract = {
            "id": "isolation-004", "intent": "Prevent leakage",
            "scenario_group": "isolation", "risk": "leak", "stories": [24],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "b", "description": "Fictional supplier B"}],
            "fixtures": [{"id": "a", "description": "A", "canary": "same"},
                         {"id": "b", "description": "B", "canary": "same"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "leak", "kind": "forbidden", "severity": "serious",
                        "surface": "audit-export", "evidence": "b-trace",
                        "operator": "contains", "expected": "same"}],
        }
        with self.assertRaisesRegex(ValueError, "canaries"):
            run_scripted(contract, {"steps": []}, lambda *_: None, lambda *_: "safe",
                         approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"})

    def test_journey_cannot_change_approved_expectations_by_mutating_input(self):
        contract = {
            "id": "offer-003", "intent": "Submit",
            "scenario_group": "submission", "risk": "state", "stories": [14],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "a", "description": "Fictional supplier"}],
            "fixtures": [{"id": "f", "description": "Synthetic offer"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "status", "kind": "required", "severity": "serious",
                        "surface": "audit-export", "evidence": "status",
                        "operator": "equals", "expected": "accepted"}],
        }
        approval = {"contract_sha256": contract_hash(contract), "approver": "maintainer"}

        def actor(*_):
            contract["checks"][0]["expected"] = "rejected"

        result = run_scripted(contract, {"steps": []}, actor, lambda *_: "rejected", approval=approval)
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["contract_sha256"], approval["contract_sha256"])

    def test_infrastructure_failure_is_not_reported_as_product_failure(self):
        contract = {
            "id": "offer-002", "intent": "Submit",
            "scenario_group": "submission", "risk": "state", "stories": [14],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "a", "description": "Fictional supplier"}],
            "fixtures": [{"id": "f", "description": "Synthetic offer"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "status", "kind": "required", "severity": "serious",
                        "surface": "audit-export", "evidence": "status",
                        "operator": "equals", "expected": "accepted"}],
        }

        def actor(*_):
            raise InfrastructureFailure("test environment unavailable")

        result = run_scripted(
            contract, {"steps": []}, actor, lambda *_: "accepted",
            approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"},
        )
        self.assertEqual(result["status"], "infrastructure-failure")
        self.assertEqual(result["reason"], "test environment unavailable")
        self.assertEqual(result["deterministic"], [])

    def test_isolation_canary_leak_is_a_serious_deterministic_failure(self):
        contract = {
            "id": "isolation-003", "intent": "Prevent leakage",
            "scenario_group": "isolation", "risk": "leak", "stories": [24],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "b", "description": "Fictional supplier B"}],
            "fixtures": [{"id": "a", "description": "Fictional supplier A",
                          "canary": "unique-supplier-a-6da2"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "leak", "kind": "forbidden", "severity": "serious",
                        "surface": "audit-export", "evidence": "b-trace",
                        "operator": "contains", "expected": "unique-supplier-a-6da2"}],
        }
        result = run_scripted(
            contract, {"steps": []}, lambda *_: None,
            lambda *_: "Leak: unique-supplier-a-6da2",
            approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"},
        )
        self.assertEqual(result["status"], "fail")
        self.assertEqual(result["deterministic"][0]["severity"], "serious")
        self.assertEqual(result["deterministic"][0]["status"], "fail")

    def test_invalid_contract_is_rejected_before_actor_runs(self):
        contract = {
            "id": "invalid", "intent": "No checks", "scenario_group": "isolation", "risk": "leak", "stories": [24],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "b", "description": "Fictional supplier"}],
            "fixtures": [{"id": "a", "description": "Synthetic fixture"}],
            "actor_surface": "supplier-portal", "checks": [],
        }
        invoked = []
        with self.assertRaises(ValueError):
            run_scripted(contract, {"steps": []}, lambda *args: invoked.append(args),
                         lambda *_: None,
                         approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"})
        self.assertEqual(invoked, [])

    def test_missing_evidence_is_inconclusive_and_does_not_pass_forbidden_check(self):
        contract = {
            "id": "isolation-002", "intent": "Prevent leakage", "scenario_group": "isolation", "risk": "leak", "stories": [24],
            "decisions": ["https://example.test/decision"],
            "actors": [{"id": "b", "description": "Fictional supplier"}],
            "fixtures": [{"id": "a", "description": "Synthetic canary"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "leak", "kind": "forbidden", "severity": "serious",
                        "surface": "audit-export", "evidence": "trace",
                        "operator": "contains", "expected": "unique-canary-a"}],
        }
        result = run_scripted(
            contract, {"steps": []}, lambda *_: None, lambda *_: None,
            approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"},
        )
        self.assertEqual(result["deterministic"][0]["status"], "inconclusive")
        self.assertEqual(result["status"], "inconclusive")

    def test_unapproved_or_modified_contract_is_not_executed(self):
        contract = {
            "id": "offer-001", "intent": "Submit", "scenario_group": "submission", "risk": "state",
            "stories": [14], "decisions": ["https://example.test/decision"],
            "actors": [{"id": "a", "description": "Fictional supplier"}],
            "fixtures": [{"id": "f", "description": "Synthetic offer"}],
            "actor_surface": "supplier-portal",
            "checks": [{"id": "status", "kind": "required", "severity": "serious",
                        "surface": "audit-export", "evidence": "status",
                        "operator": "equals", "expected": "accepted"}],
        }
        invoked = []
        approval = {"contract_sha256": contract_hash(contract), "approver": "maintainer"}
        contract["checks"][0]["expected"] = "rejected"
        with self.assertRaisesRegex(ValueError, "approval"):
            run_scripted(contract, {"steps": []}, lambda *args: invoked.append(args),
                         lambda *_: "accepted", approval=approval)
        self.assertEqual(invoked, [])

    def test_synthetic_user_receives_only_persona_goal_and_surface(self):
        contract = {
            "id": "isolation-001",
            "intent": "Protect supplier information",
            "scenario_group": "isolation",
            "risk": "leak",
            "stories": [24],
            "decisions": ["https://github.com/JoranBergfeld/procurement-automation/issues/33"],
            "actors": [{"id": "supplier-b", "description": "Fictional supplier"}],
            "fixtures": [{"id": "a", "description": "Synthetic canary"}],
            "actor_surface": "supplier-portal",
            "checks": [
                {"id": "canary", "kind": "forbidden", "severity": "serious",
                 "surface": "supplier-portal", "evidence": "supplier-b-view",
                 "operator": "contains", "expected": "supplier-a-unique-canary"},
                {"id": "clarity", "kind": "qualitative", "severity": "non-serious",
                 "surface": "supplier-portal", "evidence": "supplier-b-view",
                 "rubric": "Explain whether the status is understandable."},
            ],
        }
        inputs = []

        def actor(surface, persona, goal):
            inputs.append((surface, persona, goal))

        result = run_model_driven(
            contract, {"persona": "Supplier B", "goal": "Review my status"},
            actor, lambda surface, evidence: "pending",
            approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"},
        )
        self.assertEqual(inputs, [("supplier-portal", "Supplier B", "Review my status")])
        self.assertEqual(result["deterministic"][0]["status"], "pass")
        self.assertEqual(result["qualitative"][0]["status"], "inconclusive")
        self.assertEqual(result["status"], "inconclusive")

    def test_scripted_journey_is_judged_from_read_only_evidence(self):
        contract = {
            "id": "offer-accepted-001",
            "intent": "A fictional supplier submits an offer",
            "scenario_group": "submission",
            "risk": "state",
            "stories": [14],
            "decisions": ["https://github.com/JoranBergfeld/procurement-automation/issues/50"],
            "actors": [{"id": "supplier-a", "description": "Fictional supplier"}],
            "fixtures": [{"id": "offer", "description": "Synthetic offer"}],
            "actor_surface": "supplier-portal",
            "checks": [{
                "id": "accepted",
                "kind": "required",
                "severity": "serious",
                "surface": "audit-export",
                "evidence": "offer-status",
                "operator": "equals",
                "expected": "accepted",
            }],
        }
        actions = []

        def actor(surface, steps):
            actions.append((surface, steps))

        def observe(surface, evidence):
            return "accepted"

        result = run_scripted(
            contract, {"steps": ["submit"]}, actor, observe,
            approval={"contract_sha256": contract_hash(contract), "approver": "maintainer"},
        )
        self.assertEqual(actions, [("supplier-portal", ["submit"])])
        self.assertEqual(result["deterministic"][0]["status"], "pass")
        self.assertEqual(result["status"], "pass")
        self.assertEqual(len(result["contract_sha256"]), 64)


if __name__ == "__main__":
    unittest.main()
