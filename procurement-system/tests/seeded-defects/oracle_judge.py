"""Re-judges the lane's retained evidence with the scenario oracle.

Deterministic verification only: the oracle evaluates the approved MUT contracts against the observations
kept in report.json. No model takes part, and nothing here can turn missing evidence into a detection.
"""

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from oracle import run_scripted  # noqa: E402

# Contract evidence identifier -> field of the lane's retained evidence.
EVIDENCE = {
    "supplier-b-scoped-access-trace": "trace",
    "supplier-b-offer-view-and-download": "portal",
    "selected-review-and-current-offer-version-pair": "review",
    "supplier-action-geo-confirmation-and-acknowledgement-order": "order",
    "kpi-missing-case-full-flow-lead-time": "missing",
    "full-flow-lead-time-sample-summary": "coverage",
}
# From oracle/contracts/seeded-defects.md: the serious check that must detect each mutation.
TARGETS = {
    "tenant": "MUT-001-tenant-boundary",
    "review": "MUT-001-current-review-version",
    "kpi": "MUT-002-missing-case-outcome",
    "ack": "MUT-002-geo-confirmation-before-acknowledgement-order",
}


def _load(kind, scenario):
    return json.loads((ROOT / "oracle" / kind / f"{scenario}.json").read_text(encoding="utf-8"))


def _records_offer_view(trace):
    """The scoped access export is evidence about supplier B's offer view only when it records that view."""
    try:
        events = json.loads(trace)["events"]
    except (TypeError, ValueError, KeyError):
        return False
    return any(isinstance(event, dict) and event.get("action") == "view-offers" and event.get("result") == "allowed"
               and event.get("actor") == "supplier-silver-birch" and event.get("case_id") == "SYN-REVIEW-001" for event in events)


def _observe(evidence, identifier):
    value = evidence.get(EVIDENCE.get(identifier))
    if identifier == "supplier-b-scoped-access-trace" and not _records_offer_view(value):
        return None
    return value


def _judge(evidence):
    results = {
        scenario: run_scripted(
            _load("contracts", scenario), {"steps": []}, lambda *_: None,
            lambda _surface, identifier: _observe(evidence, identifier),
            approval=_load("approvals", scenario),
        )
        for scenario in ("MUT-001", "MUT-002")
    }
    checks = {check["id"]: check["status"] for result in results.values() for check in result["deterministic"]}
    return results, checks


def judge_report(report):
    baseline = report["baseline"]
    judged = {"contract_sha256": {}, "seeded": len(TARGETS), "runs": []}
    healthy = False
    if isinstance(baseline.get("evidence"), dict):
        results, checks = _judge(baseline["evidence"])
        judged["contract_sha256"] = {scenario: result["contract_sha256"] for scenario, result in results.items()}
        healthy = "fail" not in checks.values() and all(checks[target] == "pass" for target in TARGETS.values())
        judged["baseline"] = {
            "oracle_disposition": "pass" if healthy else "inconclusive", "lane_disposition": baseline["disposition"],
            "contracts": {scenario: result["status"] for scenario, result in results.items()}, "checks": checks,
        }
    else:
        judged["baseline"] = {"oracle_disposition": "inconclusive", "lane_disposition": baseline["disposition"]}
    for run in report["runs"]:
        target = TARGETS[run["mutation"]]
        entry = {"mutation": run["mutation"], "target_check": target, "lane_disposition": run["disposition"]}
        if healthy and isinstance(run.get("evidence"), dict):
            _, checks = _judge(run["evidence"])
            entry["checks"] = checks
            entry["oracle_disposition"] = "detected" if checks[target] == "fail" else "not-detected"
        else:
            entry["oracle_disposition"] = "unattempted"
        entry["agrees_with_lane"] = entry["oracle_disposition"] == run["disposition"]
        judged["runs"].append(entry)
    judged["detected"] = sum(run["oracle_disposition"] == "detected" for run in judged["runs"])
    agreed = all(run["agrees_with_lane"] for run in judged["runs"]) and (
        judged["baseline"]["oracle_disposition"] == judged["baseline"]["lane_disposition"])
    judged["status"] = "disagreement" if not agreed else "confirmed" if healthy else "inconclusive"
    return judged


def main(directory):
    directory = Path(directory)
    judged = judge_report(json.loads((directory / "report.json").read_text(encoding="utf-8")))
    (directory / "oracle-judgement.json").write_text(json.dumps(judged, indent=2) + "\n", encoding="utf-8")
    print(f"Oracle judgement: {judged['status']}; seeded-defect detection coverage {judged['detected']}/{judged['seeded']}")
    return 0 if judged["status"] == "confirmed" and judged["detected"] == judged["seeded"] else 1


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python oracle_judge.py <evidence-directory>")
    sys.exit(main(sys.argv[1]))
