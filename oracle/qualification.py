"""Advisory per-group qualification evaluation under the #27 criteria.

Results describe the cases tested. They are never a qualification decision, a
release gate or evidence of production reliability; the product owner decides.
"""

PROVISIONAL_SETTINGS = {
    "approved": False,
    "correct_target_percent": 95,
    "independent_floor_percent": None,
    "minimum_cases": 5,
    "allowed_regression_points": None,
    "allowed_resource_regression_percent": None,
    "time_limit_seconds_per_case": None,
    "cost_limit_usd_per_case": None,
}

_REASON_ORDER = (
    "serious-failure", "missing-approved-settings", "correct-handling-shortfall", "missing-evidence",
    "insufficient-cases", "independent-completion-shortfall", "baseline-not-comparable", "regression",
    "time-limit-exceeded", "cost-limit-exceeded", "missing-measurements",
)


def _number(value):
    value = round(value, 6)
    return int(value) if value == int(value) else value


def _percent(part, whole):
    return _number(100 * part / whole) if whole else None


def _total(cases, key):
    values = [case.get(key) for case in cases]
    return None if not values or any(value is None for value in values) else _number(sum(values))


def evaluate_group(cases, *, settings, baseline=None):
    """Evaluate one scenario group; never averaged with another group.

    Each case is ``{"outcome": "correct" | "escalated" | "incorrect" | "missing",
    "serious_failure": bool, "seconds": number | None, "cost_usd": number | None}``.
    ``baseline`` is ``None`` when no qualified baseline exists, ``{"comparable": False}``
    when one exists but cannot be compared, or the comparable baseline's counts and totals.
    """
    settings = {**PROVISIONAL_SETTINGS, **(settings or {})}
    applicable = len(cases)
    count = lambda outcome: sum(1 for case in cases if case["outcome"] == outcome)  # noqa: E731
    independent, escalations, missing = count("correct"), count("escalated"), count("missing")
    correct = independent + escalations
    serious = sum(1 for case in cases if case.get("serious_failure"))
    target, floor = settings["correct_target_percent"], settings["independent_floor_percent"]
    reasons = set()

    if serious:
        reasons.add("serious-failure")
    if not settings["approved"]:
        reasons.add("missing-approved-settings")
    if missing:
        reasons.add("missing-evidence")
    if applicable < settings["minimum_cases"]:
        reasons.add("insufficient-cases")

    correct_percent, independent_percent = _percent(correct, applicable), _percent(independent, applicable)
    if not applicable:
        target_met = None
    elif missing and _percent(correct + missing, applicable) >= target:
        target_met = None
    else:
        target_met = correct_percent >= target
    if target_met is False:
        reasons.add("correct-handling-shortfall")
    floor_met = None if floor is None or not applicable or missing else independent_percent >= floor
    if floor_met is False:
        reasons.add("independent-completion-shortfall")

    time_seconds, cost_usd = _total(cases, "seconds"), _total(cases, "cost_usd")
    if time_seconds is None or cost_usd is None:
        reasons.add("missing-measurements")
    for key, limit, reason in (("seconds", settings["time_limit_seconds_per_case"], "time-limit-exceeded"),
                               ("cost_usd", settings["cost_limit_usd_per_case"], "cost-limit-exceeded")):
        if limit is not None and any(case.get(key) is not None and case[key] > limit for case in cases):
            reasons.add(reason)

    report = {
        "applicable": applicable, "correct": correct, "correct_percent": correct_percent,
        "independent": independent, "independent_percent": independent_percent,
        "appropriate_escalations": escalations, "incorrect": count("incorrect"), "missing_evidence": missing,
        "serious_failures": serious, "time_seconds": time_seconds, "cost_usd": cost_usd,
        "group_target_met": target_met, "independent_floor_met": floor_met,
        "settings": "approved" if settings["approved"] else "unapproved",
        "correct_target_percent": target, "minimum_cases": settings["minimum_cases"],
    }

    if baseline is None:
        report.update(baseline="first-baseline", baseline_comparable=None, regression="not-applicable", regression_flag=False)
    elif not baseline.get("comparable"):
        reasons.add("baseline-not-comparable")
        report.update(baseline="not-comparable", baseline_comparable=False, regression="inconclusive", regression_flag=None)
    else:
        regressed = False
        points, resource = settings["allowed_regression_points"], settings["allowed_resource_regression_percent"]
        for key in ("correct", "independent"):
            before = _percent(baseline[key], baseline["applicable"])
            now = report[f"{key}_percent"]
            if points is not None and before is not None and now is not None and before - now > points:
                regressed = True
        for key, total in (("time", time_seconds), ("cost", cost_usd)):
            field = "time_seconds" if key == "time" else "cost_usd"
            before = baseline.get(field)
            report[f"baseline_{field}"] = before
            change = None if before in (None, 0) or total is None else _number(100 * (total - before) / before)
            report[f"{key}_regression_percent"] = change
            if resource is not None and change is not None and change > resource:
                regressed = True
        if regressed:
            reasons.add("regression")
        report.update(baseline="comparable", baseline_comparable=True,
                      regression="flagged" if regressed else "none", regression_flag=regressed)

    ordered = [reason for reason in _REASON_ORDER if reason in reasons]
    report.update(status="flagged" if ordered else "provisional-criteria-met",
                  reason=ordered[0] if ordered else None, reasons=ordered)
    return report


def evaluate_release(groups, *, held_out_protection):
    """Combine separately evaluated groups without averaging them."""
    if any(group["status"] == "flagged" for group in groups.values()):
        overall = "flagged"
    elif held_out_protection != "available":
        overall = "partial-visible-not-qualified"
    else:
        overall = "provisional-criteria-met-advisory"
    return {
        "groups": groups, "serious_failures": sum(group["serious_failures"] for group in groups.values()),
        "held_out_protection": held_out_protection, "overall": overall,
        "advisory": True, "qualified": False, "production_reliability_claim": False,
    }
