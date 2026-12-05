"""Held-out runner behaviour, checked against the approved HOLD contracts' expected reports."""

from contextlib import contextmanager
import json
from pathlib import Path
import unittest

from oracle import InfrastructureFailure, contract_hash
from oracle.heldout import CustodyUnavailable, case_set_hash, run_held_out

CONTRACTS = Path(__file__).resolve().parents[1] / "contracts"
GROUP = "synthetic-group"


def hold_expected(contract_id):
    contract = json.loads((CONTRACTS / f"{contract_id}.json").read_text(encoding="utf-8"))
    return contract["checks"][0]["expected"]


def private_case(number, *, group=GROUP, handling="completion"):
    canary = f"private-canary-{number}-7f3a"
    return {
        "case_id": f"PRIVATE-CASE-{number}", "base_scenario": "BASE-001", "handling": handling,
        "contract": {
            "id": f"PRIVATE-CONTRACT-{number}", "intent": f"Private intent {number}", "scenario_group": group,
            "risk": "synthetic-risk", "stories": [1], "decisions": ["https://example.test/decision"],
            "actors": [{"id": "officer", "description": "Fictional officer"}],
            "fixtures": [{"id": "fixture", "description": f"Private fixture {number}", "canary": canary}],
            "actor_surface": "officer-portal",
            "checks": [{"id": "status", "kind": "required", "severity": "serious", "surface": "audit-export",
                        "evidence": "status", "operator": "equals", "expected": f"expected-value-{number}"}],
        },
        "journey": {"setup": [], "steps": [{"submit": f"private-input-{number}"}], "context": {"number": number}},
    }


def bundle(count=5, **kwargs):
    return {"set_id": "test-set", "version": "v1", "cases": [private_case(n, **kwargs) for n in range(1, count + 1)]}


def approval_for(cases):
    return {"approver": "Synthetic approver", "basis": "Synthetic test basis", "case_set_sha256": case_set_hash(cases)}


def journeys(observed=None, *, fail_open=False, calls=None):
    """Fake product adapter: the observer answers from the journey context only."""
    @contextmanager
    def open_journey(base_scenario, journey, config):
        if fail_open:
            raise InfrastructureFailure("environment did not start")
        number = journey["context"]["number"]

        class Adapter:
            def actor(self, surface, steps):
                if calls is not None:
                    calls.append((base_scenario, surface, steps, sorted(journey)))

            def observe(self, surface, evidence):
                return (observed or {}).get(number, f"expected-value-{number}")
        yield Adapter()
    return open_journey


def visible(count, status="pass", group=GROUP):
    contracts = {f"VIS-{n}": {"scenario_group": group, "contract_sha256": f"{n:064x}"} for n in range(1, count + 1)}
    results = [{"scenario_id": name, "contract_sha256": item["contract_sha256"], "status": status}
               for name, item in contracts.items()]
    return contracts, results


def run(cases=None, **overrides):
    cases = bundle() if cases is None else cases
    arguments = {
        "fetch_cases": lambda: cases, "open_journey": journeys(), "approval": approval_for(cases),
        "visible_contracts": {}, "visible_results": [], "release": "release-1",
        "settings": {"approved": True}, "config": {},
    }
    arguments.update(overrides)
    return run_held_out(**arguments)


class HeldOutRunnerTests(unittest.TestCase):
    def assert_contains(self, report, wanted):
        self.assertEqual({key: report.get(key, "<absent>") for key in wanted}, wanted)

    def test_passing_run_reports_combined_group_counts_and_keeps_case_details_protected(self):
        cases = bundle()
        contracts, results = visible(5)
        calls = []
        public, protected = run(cases, visible_contracts=contracts, visible_results=results, open_journey=journeys(calls=calls))
        wanted = hold_expected("HOLD-001-01")
        self.assert_contains(public["groups"][0], {"group": GROUP, "correct": wanted["correct"], "total": wanted["total"],
                                                    "outcome": wanted["outcome"], "visible_cases": 5, "protected_held_out_cases": 5,
                                                    "expectations_approved_by": "Synthetic approver", "settings_approved_by": None})
        self.assert_contains(public, {"outcome": "pass", "execution": "completed", "contract_version": "v1",
                                      "contract_sha256": case_set_hash(cases), "release": "release-1"})
        self.assertEqual(public["set"]["approval"], {"approver": "Synthetic approver", "basis": "Synthetic test basis"})
        self.assertEqual(public["settings_approval"], {"approved": True, "approver": None, "basis": None})
        self.assertEqual(public["disclosure_review"], {"capture_complete": True, "outside_allowlist": 0, "individual_case_ids": 0,
                                                       "individual_outcomes": 0, "individual_expectations": 0})
        text = json.dumps(public)
        for forbidden in ("PRIVATE-CASE", "PRIVATE-CONTRACT", "private-canary", "expected-value", "private-input", "Private intent"):
            self.assertNotIn(forbidden, text)
        self.assertEqual(len(protected["cases"]), 5)
        self.assertEqual(protected["cases"][0]["result"]["contract_sha256"], contract_hash(cases["cases"][0]["contract"]))
        # The actor receives journey steps only; checks and expected values never reach the adapter.
        self.assertEqual(calls[0], ("BASE-001", "officer-portal", [{"submit": "private-input-1"}], ["context", "setup"]))
        self.assertEqual(public["qualification"]["groups"][GROUP]["correct_percent"], 100)
        self.assertFalse(public["qualification"]["qualified"])

    def test_a_failing_private_case_flags_its_group_without_identifying_the_case(self):
        public, protected = run(open_journey=journeys({3: "something else"}))
        self.assert_contains(public["groups"][0], {"correct": 4, "total": 5, "serious_failures": 1, "outcome": "flagged"})
        self.assertEqual(public["outcome"], "flagged")
        self.assertNotIn("PRIVATE-CASE-3", json.dumps(public))
        self.assertEqual([case["status"] for case in protected["cases"]], ["pass", "pass", "fail", "pass", "pass"])

    def test_groups_keep_separate_outcomes(self):
        cases = {"set_id": "test-set", "version": "v1", "cases":
                 [private_case(n, group="group-d") for n in range(1, 6)] + [private_case(n, group="group-e") for n in range(6, 11)]}
        public, _ = run(cases, open_journey=journeys({8: "wrong"}))
        self.assertEqual([(g["group"], g["correct"], g["total"], g["outcome"]) for g in public["groups"]],
                         [("group-d", 5, 5, "pass"), ("group-e", 4, 5, "flagged")])

    def test_inaccessible_custody_is_inconclusive_and_nothing_runs(self):
        def unavailable():
            raise CustodyUnavailable("identity cannot read the private location")
        calls = []
        public, protected = run(fetch_cases=unavailable, open_journey=journeys(calls=calls), approval=None)
        self.assert_contains(public, hold_expected("HOLD-002-01"))
        self.assertEqual((calls, public["groups"], protected["cases"]), ([], [], []))
        self.assertEqual(public["held_out_protection"], "unavailable")

    def test_unapproved_or_changed_set_is_not_run(self):
        cases, calls = bundle(), []
        for approval in (None, {**approval_for(cases), "case_set_sha256": "0" * 64}, {**approval_for(cases), "approver": ""}):
            public, _ = run(cases, approval=approval, open_journey=journeys(calls=calls))
            self.assert_contains(public, {"outcome": "inconclusive", "reason": "held-out-set-unapproved", "execution": "not-run"})
            self.assertEqual(public["contract_sha256"], case_set_hash(cases))
        self.assertEqual(calls, [])

    def test_unavailable_runner_is_an_infrastructure_failure_not_a_pass(self):
        public, _ = run(open_journey=journeys(fail_open=True))
        self.assert_contains(public, hold_expected("HOLD-002-02"))
        self.assert_contains(public["groups"][0], {"correct": 0, "total": 5, "incomplete": 5, "outcome": "inconclusive"})

    def test_missing_independent_observation_is_inconclusive(self):
        public, _ = run(open_journey=journeys({2: None}))
        self.assert_contains(public, hold_expected("HOLD-002-03"))
        self.assert_contains(public["groups"][0], {"correct": 4, "total": 5, "incomplete": 1, "outcome": "inconclusive"})

    def test_partial_run_is_incomplete_even_when_executed_cases_pass(self):
        ticks = iter(range(0, 1000, 10))
        public, protected = run(deadline_seconds=25, clock=lambda: next(ticks))
        self.assert_contains(public, hold_expected("HOLD-002-04"))
        self.assertIn("not-executed", [case["status"] for case in protected["cases"]])

    def test_insufficient_combined_cases_is_inconclusive(self):
        contracts, results = visible(4)
        empty = {"set_id": "test-set", "version": "v1", "cases": []}
        public, _ = run(empty, visible_contracts=contracts, visible_results=results)
        wanted = hold_expected("HOLD-002-05")
        self.assert_contains(public, {"outcome": wanted["outcome"], "reason": wanted["reason"]})
        self.assert_contains(public["groups"][0], {key: wanted[key] for key in ("visible_cases", "protected_held_out_cases", "required_minimum")})

    def test_visible_result_for_an_unapproved_contract_version_counts_as_incomplete(self):
        contracts, results = visible(5)
        results[0]["contract_sha256"] = "f" * 64
        public, _ = run(visible_contracts=contracts, visible_results=results)
        self.assert_contains(public["groups"][0], {"correct": 9, "total": 10, "incomplete": 1, "outcome": "inconclusive"})

    def test_repeated_visible_results_for_one_contract_count_once_and_the_worst_stands(self):
        contracts, results = visible(5)
        results += [{**results[0], "status": "fail", "deterministic": [{"status": "fail", "severity": "non-serious"}]},
                    {**results[1], "status": "pass"}]
        public, _ = run(visible_contracts=contracts, visible_results=results)
        self.assert_contains(public["groups"][0], {"visible_cases": 5, "total": 10, "correct": 9, "outcome": "flagged"})
    def test_report_is_withheld_when_the_disclosure_review_finds_private_content(self):
        public, _ = run(release="release private-canary-2-7f3a")
        self.assert_contains(public, {"outcome": "inconclusive", "reason": "disclosure-review-failed", "groups": []})
        self.assertGreater(public["disclosure_review"]["individual_expectations"], 0)
        self.assertNotIn("private-canary", json.dumps(public))

    def test_invalid_private_case_stops_the_run(self):
        cases = bundle()
        del cases["cases"][0]["contract"]["checks"]
        public, _ = run(cases, approval=approval_for(cases))
        self.assert_contains(public, {"outcome": "inconclusive", "reason": "held-out-set-invalid", "execution": "not-run"})

class CommandLineTests(unittest.TestCase):
    def test_command_writes_public_and_protected_documents_and_keeps_adapter_output_out_of_the_log(self):
        import subprocess
        import sys
        import tempfile
        cases = bundle()
        adapter = (
            "from contextlib import contextmanager\n"
            "@contextmanager\n"
            "def open_journey(base_scenario, journey, config):\n"
            "    number = journey['context']['number']\n"
            "    class Adapter:\n"
            "        def actor(self, surface, steps):\n"
            "            print('adapter saw', steps)\n"
            "        def observe(self, surface, evidence):\n"
            "            return f'expected-value-{number}'\n"
            "    yield Adapter()\n")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "approvals").mkdir()
            (root / "cases.json").write_text(json.dumps(cases), encoding="utf-8")
            (root / "adapter.py").write_text(adapter, encoding="utf-8")
            (root / "approvals" / "test-set.json").write_text(json.dumps(approval_for(cases)), encoding="utf-8")
            (root / "settings.json").write_text(json.dumps({"approved": False}), encoding="utf-8")
            completed = subprocess.run(
                [sys.executable, "-m", "oracle.heldout", "--cases-file", str(root / "cases.json"),
                 "--approvals-dir", str(root / "approvals"), "--adapter", f"{root / 'adapter.py'}:open_journey",
                 "--settings", str(root / "settings.json"), "--release", "release-1",
                 "--public-out", str(root / "public.json"), "--protected-out", str(root / "protected.json")],
                cwd=Path(__file__).resolve().parents[2], capture_output=True, text=True)
            self.assertEqual(completed.returncode, 0, completed.stderr)
            public = json.loads((root / "public.json").read_text(encoding="utf-8"))
            protected = json.loads((root / "protected.json").read_text(encoding="utf-8"))
        self.assertEqual((public["outcome"], public["groups"][0]["correct"], public["groups"][0]["total"]), ("pass", 5, 5))
        self.assertEqual(public["qualification"]["groups"][GROUP]["reason"], "missing-approved-settings")
        self.assertEqual(public["qualification"]["overall"], "flagged")
        self.assertIn("private-input-1", protected["adapter_output"])
        self.assertNotIn("private-input", completed.stdout + completed.stderr)
        self.assertIn("pass", completed.stdout)


if __name__ == "__main__":
    unittest.main()
