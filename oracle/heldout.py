"""Held-out advisory runner: private cases in, group-level content-free report out.

The private case set never enters this repository. ``run_held_out`` returns two
documents: a public report limited to group-level counts and outcomes, and
protected evidence that must only be written to access-controlled storage.
"""

import argparse
from contextlib import contextmanager
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import sys
import tempfile
import time

from . import CustodyUnavailable, InfrastructureFailure, _VALIDATOR, contract_hash, run_scripted
from .qualification import PROVISIONAL_SETTINGS, evaluate_group, evaluate_release

SCHEMA = "held-out-report/v1"
LIMITATIONS = [
    "Advisory only: not a qualification decision, release gate or evidence of production reliability.",
    "Expectations are AI-authored; the approval shown is an exact-hash assertion, not a signature or independent assurance.",
    "The disclosure review is performed by this runner on its own public report; it is not an independent audit.",
    "Only scripted journeys run in this lane. Qualitative checks are judged by a second model only when one is configured.",
    "Independent completion follows each case's declared handling; cost is not measured.",
]
_NO_REVIEW = {"capture_complete": False, "outside_allowlist": 0, "individual_case_ids": 0,
              "individual_outcomes": 0, "individual_expectations": 0}
_ALLOWED_KEYS = {
    "schema", "release", "set", "id", "version", "case_set_sha256", "approval", "approver", "basis",
    "contract_version", "contract_sha256", "execution", "outcome", "reason", "groups", "group",
    "visible_cases", "protected_held_out_cases", "correct", "total", "incomplete", "serious_failures",
    "required_minimum", "qualification", "held_out_protection", "expectations", "disclosure_review",
    "limitations", "overall", "advisory", "qualified", "production_reliability_claim", *_NO_REVIEW,
    "settings_approval", "approved", "expectations_approved_by", "settings_approved_by",
    # per-group qualification fields
    "applicable", "correct_percent", "independent", "independent_percent", "appropriate_escalations",
    "incorrect", "missing_evidence", "time_seconds", "cost_usd", "group_target_met", "independent_floor_met",
    "settings", "correct_target_percent", "minimum_cases", "baseline", "baseline_comparable", "regression",
    "regression_flag", "status", "reasons",
}


def case_set_hash(bundle):
    """Canonical SHA-256 of a private case set; the value an approval record must name."""
    canonical = {key: bundle.get(key) for key in ("set_id", "version", "cases")}
    encoded = json.dumps(canonical, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def _strings(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _strings(item)
    elif isinstance(value, list):
        for item in value:
            yield from _strings(item)


def _validate(bundle):
    if not isinstance(bundle, dict) or not all(isinstance(bundle.get(key), str) and bundle[key].strip() for key in ("set_id", "version")):
        return False
    cases = bundle.get("cases")
    if not isinstance(cases, list):
        return False
    case_ids, hashes = set(), set()
    for case in cases:
        if not isinstance(case, dict) or not isinstance(case.get("case_id"), str) or not isinstance(case.get("base_scenario"), str):
            return False
        journey, contract = case.get("journey"), case.get("contract")
        if case.get("handling") not in ("completion", "escalation") or not isinstance(journey, dict) \
                or not isinstance(journey.get("steps"), list) or not isinstance(contract, dict):
            return False
        if any(True for _ in _VALIDATOR.iter_errors(contract)):
            return False
        digest = contract_hash(contract)
        if case["case_id"] in case_ids or digest in hashes:
            return False
        case_ids.add(case["case_id"])
        hashes.add(digest)
    return True


def _sensitive_tokens(bundle, public_vocabulary):
    """Strings that identify a private case or its expectations, excluding public vocabulary."""
    public = set(public_vocabulary)
    identifiers, content = set(), set()
    for case in bundle.get("cases", []):
        contract = case["contract"]
        identifiers.update((case["case_id"], contract["id"]))
        content.add(contract["intent"])
        for fixture in contract["fixtures"]:
            content.update(value for value in (fixture["description"], fixture.get("canary")) if value)
        for check in contract["checks"]:
            content.update(_strings(check.get("expected")))
        content.update(_strings(case["journey"]))
    keep = lambda values: {value for value in values if len(value) >= 6 and value not in public}  # noqa: E731
    return keep(identifiers), keep(content) - keep(identifiers)


def _outside_allowlist(value, keyed_by_group=False):
    """Count report keys outside the safe-output allowlist; group names may key the qualification groups."""
    if isinstance(value, dict):
        return sum((0 if keyed_by_group else key not in _ALLOWED_KEYS)
                   + _outside_allowlist(item, key == "groups" and isinstance(item, dict))
                   for key, item in value.items())
    if isinstance(value, list):
        return sum(_outside_allowlist(item) for item in value)
    return 0


def _per_case_entries(value, key=None):
    if isinstance(value, dict):
        return sum(_per_case_entries(item, name) for name, item in value.items())
    if isinstance(value, list):
        own = sum(1 for item in value if isinstance(item, dict)) if key != "groups" else 0
        return own + sum(_per_case_entries(item) for item in value)
    return 0


def review_disclosure(public_report, bundle, *, public_vocabulary=(), captures=()):
    """Check everything implementer-visible for private identifiers, outcomes and expectations."""
    texts = [json.dumps(public_report, ensure_ascii=False), *captures]
    identifiers, content = _sensitive_tokens(bundle, public_vocabulary)
    found = lambda tokens: sum(1 for token in tokens for text in texts if token in text)  # noqa: E731
    return {"capture_complete": all(isinstance(text, str) for text in texts),
            "outside_allowlist": _outside_allowlist(public_report),
            "individual_case_ids": found(identifiers),
            "individual_outcomes": _per_case_entries(public_report),
            "individual_expectations": found(content)}


def _serious(result):
    return any(entry["status"] == "fail" and entry["severity"] == "serious" for entry in (result or {}).get("deterministic", []))


def _group_outcome(correct, incorrect, incomplete, serious, settings):
    total = correct + incorrect + incomplete
    target = settings["correct_target_percent"]
    if serious:
        return "flagged", "serious-failure"
    if total and incorrect and 100 * (total - incorrect) / total < target:
        return "flagged", "correct-handling-shortfall"
    if incomplete:
        return "inconclusive", "evidence-incomplete"
    if total < settings["minimum_cases"]:
        return "inconclusive", "insufficient-cases"
    return ("pass", None) if 100 * correct / total >= target else ("flagged", "correct-handling-shortfall")


def _stopped(reason, execution, bundle=None):
    report = {"schema": SCHEMA, "outcome": "inconclusive", "reason": reason, "execution": execution, "groups": [],
              "held_out_protection": "unavailable", "disclosure_review": dict(_NO_REVIEW), "limitations": LIMITATIONS}
    if bundle is not None:
        report.update(contract_version=bundle.get("version"), contract_sha256=case_set_hash(bundle))
    return report, {"cases": [], "reason": reason}


def run_held_out(*, fetch_cases, open_journey, approval, visible_contracts, visible_results=None, release,
                 settings=None, config=None, public_vocabulary=(), deadline_seconds=None, clock=time.monotonic,
                 judge=None, models_under_test=()):
    """Run the private set and return ``(public_report, protected_evidence)``.

    ``open_journey(base_scenario, journey, config)`` is the product-side adapter: a context manager
    yielding ``actor(surface, steps)`` and read-only ``observe(surface, evidence)``. It receives only
    the journey's ``setup`` and ``context``; contracts, checks and expected values stay in the oracle.
    """
    declared = dict(settings or {})
    settings = {**PROVISIONAL_SETTINGS, **{key: value for key, value in declared.items() if key in PROVISIONAL_SETTINGS}}
    settings_approval = {"approved": bool(settings["approved"]), "approver": declared.get("approver"), "basis": declared.get("basis")}
    try:
        bundle = fetch_cases()
    except CustodyUnavailable:
        return _stopped("custody-inaccessible", "not-run")
    try:
        valid = _validate(bundle)
    except (TypeError, ValueError, KeyError):
        valid = False
    if not valid:
        return _stopped("held-out-set-invalid", "not-run")
    set_hash = case_set_hash(bundle)
    if not approval or not str(approval.get("approver") or "").strip() or approval.get("case_set_sha256") != set_hash:
        return _stopped("held-out-set-unapproved", "not-run", bundle)

    # Each entry: (group, status, serious, handling, seconds, origin)
    entries, protected_cases = [], []
    start = clock()
    stopped = False
    for case in bundle["cases"]:
        contract, journey = case["contract"], case["journey"]
        record = {"case_id": case["case_id"], "base_scenario": case["base_scenario"], "group": contract["scenario_group"],
                  "contract_sha256": contract_hash(contract), "result": None, "seconds": None}
        if stopped or (deadline_seconds is not None and clock() - start > deadline_seconds):
            stopped = True
            record["status"] = "not-executed"
        else:
            began = clock()
            try:
                with open_journey(case["base_scenario"],
                                  {"setup": journey.get("setup", []), "context": journey.get("context", {})},
                                  dict(config or {})) as adapter:
                    record["result"] = run_scripted(
                        contract, {"steps": journey["steps"]}, adapter.actor, adapter.observe,
                        approval={"approver": approval["approver"], "contract_sha256": record["contract_sha256"]},
                        judge=judge, models_under_test=models_under_test)
                record["status"] = record["result"]["status"]
            except InfrastructureFailure as error:
                record.update(status="infrastructure-failure", error=str(error))
            except Exception as error:  # noqa: BLE001 - an adapter defect must not become a pass or stop the run
                record.update(status="incomplete", error=f"{type(error).__name__}: {error}")
            record["seconds"] = clock() - began
        protected_cases.append(record)
        entries.append((record["group"], record["status"], _serious(record["result"]), case["handling"], record["seconds"], "held-out"))

    # One visible case per contract: repeated results for the same contract count once and the worst one stands.
    worst = {}
    for result in visible_results or []:
        known = visible_contracts.get(result.get("scenario_id"))
        if not known:
            continue
        verified = result.get("contract_sha256") == known["contract_sha256"]
        status = result.get("status") if verified else "unverified-contract-version"
        rank = 0 if status == "fail" else 2 if status == "pass" else 1
        entry = (known["scenario_group"], status, verified and _serious(result),
                 result.get("handling", "completion"), None, "visible")
        if result["scenario_id"] not in worst or rank < worst[result["scenario_id"]][0]:
            worst[result["scenario_id"]] = (rank, entry)
    entries.extend(entry for _, entry in worst.values())

    groups, qualification = [], {}
    for name in sorted({entry[0] for entry in entries}):
        members = [entry for entry in entries if entry[0] == name]
        correct = sum(1 for entry in members if entry[1] == "pass")
        incorrect = sum(1 for entry in members if entry[1] == "fail")
        incomplete = len(members) - correct - incorrect
        serious = sum(1 for entry in members if entry[2])
        outcome, reason = _group_outcome(correct, incorrect, incomplete, serious, settings)
        groups.append({"group": name, "visible_cases": sum(1 for entry in members if entry[5] == "visible"),
                       "protected_held_out_cases": sum(1 for entry in members if entry[5] == "held-out"),
                       "correct": correct, "total": len(members), "incomplete": incomplete, "serious_failures": serious,
                       "required_minimum": settings["minimum_cases"], "outcome": outcome, "reason": reason,
                       "expectations_approved_by": approval["approver"],
                       "settings_approved_by": settings_approval["approver"] if settings_approval["approved"] else "unapproved"})
        qualification[name] = evaluate_group([
            {"outcome": {"pass": "correct" if entry[3] == "completion" else "escalated", "fail": "incorrect"}.get(entry[1], "missing"),
             "serious_failure": entry[2], "seconds": entry[4], "cost_usd": None} for entry in members
        ], settings=settings, baseline=None)

    held_out = [entry for entry in entries if entry[5] == "held-out"]
    statuses = [entry[1] for entry in entries]
    outcomes = [group["outcome"] for group in groups]
    outcome = "flagged" if "flagged" in outcomes else "inconclusive" if "inconclusive" in outcomes or not groups else "pass"
    if held_out and all(entry[1] == "infrastructure-failure" for entry in held_out):
        execution, gap = "infrastructure-failure", "runner-unavailable"
    elif "not-executed" in statuses:
        execution, gap = "incomplete", "run-incomplete"
    elif any(status not in ("pass", "fail") for status in statuses):
        execution, gap = "incomplete", "evidence-incomplete"
    else:
        execution, gap = "completed", next((group["reason"] for group in groups if group["outcome"] == "inconclusive"),
                                           None if groups else "insufficient-cases")
    reason = next((group["reason"] for group in groups if group["outcome"] == "flagged"), None) if outcome == "flagged" \
        else gap if outcome == "inconclusive" else None

    protection = "available" if held_out and execution != "infrastructure-failure" else "unavailable"
    public = {
        "schema": SCHEMA, "release": release,
        "set": {"id": bundle["set_id"], "version": bundle["version"], "case_set_sha256": set_hash,
                "approval": {"approver": approval["approver"], "basis": approval.get("basis")}},
        "contract_version": bundle["version"], "contract_sha256": set_hash,
        "execution": execution, "outcome": outcome, "reason": reason, "groups": groups,
        "qualification": evaluate_release(qualification, held_out_protection=protection),
        "settings_approval": settings_approval,
        "held_out_protection": protection, "expectations": "approved-under-recorded-basis",
        "limitations": LIMITATIONS,
    }
    review = review_disclosure(public, bundle, public_vocabulary=public_vocabulary)
    protected = {"release": release, "set": public["set"], "cases": protected_cases, "public_report": public,
                 "disclosure_review": review}
    if not review["capture_complete"] or any(value for key, value in review.items() if key != "capture_complete"):
        withheld, _ = _stopped("disclosure-review-failed", execution, bundle)
        withheld["disclosure_review"] = review
        return withheld, protected
    public["disclosure_review"] = review
    return public, protected


def _load_callable(spec):
    path, _, name = spec.rpartition(":")
    module_spec = importlib.util.spec_from_file_location("held_out_product_adapter", path)
    module = importlib.util.module_from_spec(module_spec)
    module_spec.loader.exec_module(module)
    return getattr(module, name)


def load_visible_contracts(contracts_dir, approvals_dir):
    """Public contracts whose exact hash has an approval record, plus the public vocabulary."""
    contracts, vocabulary = {}, set()
    for path in sorted(Path(contracts_dir).glob("*.json")):
        contract = json.loads(path.read_text(encoding="utf-8"))
        vocabulary.update(_strings(contract))
        approval = Path(approvals_dir) / f"{contract['id']}.json"
        if not approval.exists():
            approval = Path(approvals_dir) / f"{contract['id'].upper()}.json"
        digest = contract_hash(contract)
        if approval.exists() and json.loads(approval.read_text(encoding="utf-8")).get("contract_sha256") == digest:
            contracts[contract["id"]] = {"scenario_group": contract["scenario_group"], "contract_sha256": digest}
    return contracts, vocabulary


@contextmanager
def _captured_output():
    """Send everything written to stdout and stderr, including by child processes, to a private file."""
    sys.stdout.flush()
    sys.stderr.flush()
    saved = os.dup(1), os.dup(2)
    with tempfile.TemporaryFile(mode="w+b") as capture:
        os.dup2(capture.fileno(), 1)
        os.dup2(capture.fileno(), 2)
        text = {}
        try:
            yield text
        finally:
            sys.stdout.flush()
            sys.stderr.flush()
            os.dup2(saved[0], 1)
            os.dup2(saved[1], 2)
            os.close(saved[0])
            os.close(saved[1])
            capture.seek(0)
            text["value"] = capture.read().decode("utf-8", errors="replace")


def main(argv=None):
    root = Path(__file__).resolve().parent
    parser = argparse.ArgumentParser(prog="python -m oracle.heldout", description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--registry", help="private custody registry host; cases and evidence are OCI artifacts")
    source.add_argument("--cases-file", help="local case file (authoring checks only; never inside a git worktree)")
    parser.add_argument("--cases-repository", default="held-out/cases")
    parser.add_argument("--cases-tag", default="current")
    parser.add_argument("--evidence-repository", default="held-out/evidence")
    parser.add_argument("--approvals-dir", default=str(root / "approvals" / "held-out"))
    parser.add_argument("--contracts-dir", default=str(root / "contracts"))
    parser.add_argument("--contract-approvals-dir", default=str(root / "approvals"))
    parser.add_argument("--settings", default=str(root / "qualification-settings.json"))
    parser.add_argument("--adapter", required=True, help="product adapter as path/to/file.py:callable")
    parser.add_argument("--target-url", default="")
    parser.add_argument("--release", required=True)
    parser.add_argument("--visible-results")
    parser.add_argument("--model-under-test", action="append", default=[],
                        help="model name used by a product agent; the qualitative judge must be a different model")
    parser.add_argument("--deadline-seconds", type=float)
    parser.add_argument("--public-out", required=True)
    parser.add_argument("--protected-out", help="local protected evidence file (authoring checks only)")
    args = parser.parse_args(argv)

    from .judge import judge_from_environment
    store = None
    if args.registry:
        from .private_store import RegistryStore, azure_cli_token
        store = RegistryStore(args.registry, azure_cli_token)

    def fetch():
        if store:
            return store.fetch_json(args.cases_repository, args.cases_tag)
        try:
            return json.loads(Path(args.cases_file).read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise CustodyUnavailable("case file is unreadable") from None

    try:
        bundle = fetch()
        fetch_cases = lambda: bundle  # noqa: E731
    except CustodyUnavailable as error:
        bundle, failure = None, error

        def fetch_cases():
            raise failure

    approval = None
    set_id = bundle.get("set_id") if isinstance(bundle, dict) else None
    if isinstance(set_id, str) and set_id.replace("-", "").isalnum():
        record = Path(args.approvals_dir) / f"{set_id}.json"
        if record.exists():
            approval = json.loads(record.read_text(encoding="utf-8"))
    settings = json.loads(Path(args.settings).read_text(encoding="utf-8")) if Path(args.settings).exists() else None
    visible_contracts, vocabulary = load_visible_contracts(args.contracts_dir, args.contract_approvals_dir)
    visible_results = json.loads(Path(args.visible_results).read_text(encoding="utf-8")) if args.visible_results else []

    with _captured_output() as captured:
        try:
            open_journey = _load_callable(args.adapter)
        except Exception:  # noqa: BLE001 - a missing adapter is an unavailable runner, not a pass
            @contextmanager
            def open_journey(*_):
                raise InfrastructureFailure("product adapter could not be loaded")
                yield
        public, protected = run_held_out(
            fetch_cases=fetch_cases, open_journey=open_journey, approval=approval,
            visible_contracts=visible_contracts, visible_results=visible_results, release=args.release,
            settings=settings, config={"target_url": args.target_url or None, "release": args.release},
            public_vocabulary=vocabulary, deadline_seconds=args.deadline_seconds,
            judge=judge_from_environment(), models_under_test=args.model_under_test)
    protected["adapter_output"] = captured["value"]

    try:
        if store and protected["cases"]:
            stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            safe_release = "".join(character if character.isalnum() else "-" for character in args.release)[:60]
            store.store_json(args.evidence_repository, f"{safe_release}-{stamp}", protected)
        elif args.protected_out:
            Path(args.protected_out).write_text(json.dumps(protected, indent=1, ensure_ascii=False), encoding="utf-8")
    except (CustodyUnavailable, OSError):
        public, _ = _stopped("evidence-retention-failed", public["execution"], bundle)

    Path(args.public_out).write_text(json.dumps(public, indent=1, ensure_ascii=False), encoding="utf-8")
    print(f"held-out advisory run: outcome={public['outcome']} reason={public['reason']} execution={public['execution']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())