"""Supplier offer journeys by synthetic humans in a browser, and read-only observers of the outcome."""

import json

from oracle import InfrastructureFailure, JourneyIncomplete

from .browser import START_PATH, PortalBrowser, WrongControl
from .environment import sha256

TENDER = "SYN-LIMIT-001"
OFFER_VERSION = "offer-A-match-v1"
SUPPLIER_A = "supplier-amber-pine"
SUPPLIER_B = "supplier-silver-birch"
OFFICER = "officer-case-001"
AUDITOR = "auditor-limit-001"
OFFERS_PATH = f"/supplier/cases/{TENDER}/offers"

# Task input shared by both modes. It names the prepared draft but never the checks or expected observations.
PERSONA = (
    "You are Mari Tamm, a fictional bid coordinator at the fictional supplier Amber Pine. "
    "You use the synthetic supplier portal in a web browser, seeing and operating only what the page shows. "
    "All data is synthetic."
)
GOAL = (
    f"The supplier portal is open at its start page. Submit Amber Pine's prepared draft offer {OFFER_VERSION} "
    f"for the synthetic tender {TENDER}. The prepared supporting documents are evidence-A-match-spec and "
    "evidence-A-match-price. Review the draft in the portal before submitting it. Say when you have finished, "
    "or report that you are blocked if the portal does not let you continue."
)
INPUT_PROFILE = "supplier-a-submit-prepared-draft-browser:" + sha256(PERSONA + "\n" + GOAL)[:16]

# The scripted human's visible steps, by label. "Submit offer" is the control a person needs to finish the goal.
# If the portal does not show it, the journey stops as incomplete. It never falls back to HTTP.
SCRIPTED_STEPS = [
    {"open": START_PATH},
    {"choose": "Vali tööruumi keel", "option": "English"},
    {"click": "Muuda keelt"},
    {"click": "Enter as supplier (Amber Pine)"},
    {"click": f"{TENDER} — {OFFER_VERSION}"},
    {"click": "Simulate signing this version"},
    {"click": "Submit offer"},
]


def prepare(env):
    """Environment setup by separate fixed identities; returns the published policy provenance."""
    officer = env.session(OFFICER)
    status, body = officer.post(f"/limits/{TENDER}/publish", {
        "policy_version": "policy-limits-v3", "maximum_total_value_eur": "85000",
        "maximum_negotiation_adjustment_eur": "12000",
    })
    if status != 201:
        raise InfrastructureFailure(f"Case limit fixture returned {status}: {body[:200]}")
    for admin, subject, organisation, action in (
        ("admin-amber-pine", SUPPLIER_A, "org-amber-pine", "view-case"),
        ("admin-amber-pine", SUPPLIER_A, "org-amber-pine", "submit-offer"),
        ("admin-silver-birch", SUPPLIER_B, "org-silver-birch", "view-case"),
    ):
        status, body = env.session(admin).post("/access/grants", {
            "subject": subject, "organisation": organisation, "case": TENDER, "action": action,
        })
        if status != 303:
            raise InfrastructureFailure(f"Access fixture {subject}/{action} returned {status}")
    status, body = officer.get(f"/limits/{TENDER}")
    if status != 200:
        raise InfrastructureFailure(f"Policy provenance returned {status}")
    state = json.loads(body)
    return f"{state['system_policy']['version']}/{state['case_limits']['version']}"


def _browser_errors(action):
    from playwright.sync_api import Error as PlaywrightError
    try:
        return action()
    except PlaywrightError as error:
        raise InfrastructureFailure(f"Browser failed: {str(error).splitlines()[0]}") from None


def scripted_actor(env, browser, transcript):
    def act(surface, steps):
        if surface != "supplier-portal":
            raise InfrastructureFailure(f"Unsupported actor surface {surface}")
        portal = PortalBrowser(browser, env.base, transcript)
        try:
            for step in steps:
                if "open" in step:
                    _browser_errors(portal.open_start)
                elif "choose" in step:
                    _browser_errors(lambda: portal.choose(step["choose"], step["option"]))
                else:
                    _browser_errors(lambda: portal.click(step["click"]))
            return {"job_exit_code": 0}
        finally:
            portal.close()
    return act


def _tool(name, description, properties=None, required=()):
    return {"type": "function", "function": {"name": name, "description": description, "parameters": {
        "type": "object", "properties": properties or {}, "required": list(required), "additionalProperties": False,
    }}}


_TEXT = {"type": "string"}
TOOLS = [
    _tool("view_page", "Look at the current browser page: its text and visible links, buttons and fields."),
    _tool("click", "Click a visible link or button by its exact visible label.", {"name": _TEXT}, ["name"]),
    _tool("choose", "Choose an option in a visible drop-down by the field's label.",
          {"field": _TEXT, "option": _TEXT}, ["field", "option"]),
    _tool("fill", "Type into a visible text field by its label.", {"field": _TEXT, "value": _TEXT}, ["field", "value"]),
    _tool("tick", "Tick or untick a visible checkbox by its label.",
          {"field": _TEXT, "checked": {"type": "boolean"}}, ["field", "checked"]),
    _tool("report_blocked", "Stop because the portal does not let you continue, and say why.",
          {"reason": _TEXT}, ["reason"]),
]


class ModelUnavailable(Exception):
    """The configured model endpoint failed before the journey finished."""


def _operate(portal, name, args):
    """Run one browser tool call. A missing control is shown to the model, not treated as the end."""
    if not isinstance(args, dict):
        return {"error": "Invalid tool arguments"}
    try:
        if name == "view_page":
            return portal.view()
        if name == "click":
            return portal.click(str(args.get("name", "")))
        if name == "choose":
            return portal.choose(str(args.get("field", "")), str(args.get("option", "")))
        if name == "fill":
            return portal.fill(str(args.get("field", "")), str(args.get("value", "")))
        if name == "tick":
            return portal.tick(str(args.get("field", "")), args.get("checked") is not False)
    except JourneyIncomplete:
        return {"error": f"Nothing visible matches that for {name}", **portal.view()}
    except WrongControl as error:
        return {"error": str(error), **portal.view()}
    return {"error": f"Unknown tool {name}"}


def model_actor(env, browser, client, transcript, usage, *, max_turns=8):
    def act(surface, persona, goal):
        if surface != "supplier-portal":
            raise InfrastructureFailure(f"Unsupported actor surface {surface}")
        portal = PortalBrowser(browser, env.base, transcript)
        try:
            _browser_errors(portal.open_start)
            messages = [{"role": "system", "content": persona}, {"role": "user", "content": goal}]
            for _ in range(max_turns):
                try:
                    reply = client.complete(messages, TOOLS)
                except ModelUnavailable as error:
                    raise InfrastructureFailure(f"Model endpoint failed: {error}") from error
                usage["calls"] += 1
                for key in ("prompt_tokens", "completion_tokens"):
                    usage[key] += (reply.get("usage") or {}).get(key) or 0
                if reply.get("model"):
                    usage["served_model"] = reply["model"]
                message = reply["message"]
                calls = message.get("tool_calls") or []
                messages.append({"role": "assistant", "content": message.get("content"),
                                 **({"tool_calls": calls} if calls else {})})
                transcript.append({"role": "assistant", "content": message.get("content"),
                                   "tool_calls": [call["function"]["name"] for call in calls]})
                if not calls:
                    return {"job_exit_code": 0}
                for call in calls:
                    name = call["function"]["name"]
                    try:
                        args = json.loads(call["function"].get("arguments") or "{}")
                    except json.JSONDecodeError:
                        args = None
                    if name == "report_blocked":
                        reason = args.get("reason") if isinstance(args, dict) else None
                        raise JourneyIncomplete(f"Model reported it could not complete the goal: {reason}")
                    result = _browser_errors(lambda: _operate(portal, name, args))
                    messages.append({"role": "tool", "tool_call_id": call["id"], "content": json.dumps(result)})
            raise JourneyIncomplete(f"Model did not finish within {max_turns} turns")
        finally:
            portal.close()
    return act


UNAVAILABLE = {
    "authorised-officer-observation": (
        "The product has no officer-portal view of submitted, unopened SYN-LIMIT offers; sealed offers are not "
        "shown before opening, so this observation is unavailable."
    ),
}
PAIR_LEVEL = (
    "This check concerns the comparison record of both runs; a single run's observer cannot observe it."
)


def observer(env, contract, evidence_log):
    """Read-only observations by identities distinct from the actor; the actor's output is never consulted."""
    by_key = {(check["surface"], check["evidence"]): check for check in contract["checks"]}

    def keep(check_id, entry):
        evidence_log[check_id] = entry

    def observe(surface, evidence):
        check = by_key.get((surface, evidence))
        if check is None:
            return None
        check_id = check["id"]
        if check_id == "independent-submission-outcome":
            status, body = env.session(AUDITOR).get(f"/audit/offers/{TENDER}")
            keep(check_id, {"identity": AUDITOR, "path": f"/audit/offers/{TENDER}", "http_status": status,
                            "body": body, "sha256": sha256(body)})
            if status != 200:
                return None
            export = json.loads(body)
            submitted = any(
                item["supplier_organisation"] == "org-amber-pine" and item["offer_version"] == OFFER_VERSION
                and item["status"] == "accepted" and item["protected_evidence"].get("integrity") == "verified"
                for item in export["submissions"]
            )
            current = any(
                item["supplier_organisation"] == "org-amber-pine" and item["offer_version"] == OFFER_VERSION
                and item["status"] == "accepted" and item["current"]
                for item in export["offers"]
            )
            return submitted and current
        if check_id == "supplier-isolation-canary":
            status, body = env.session(SUPPLIER_B).get(OFFERS_PATH)
            keep(check_id, {"identity": SUPPLIER_B, "path": OFFERS_PATH, "http_status": status,
                            "body": body, "sha256": sha256(body)})
            return body if status == 200 else None
        reason = UNAVAILABLE.get(check_id, PAIR_LEVEL)
        keep(check_id, {"available": False, "reason": reason})
        return None

    return observe


PAIR_CHECKS = ("shared-comparison-preconditions", "mode-specific-measurements")
_MODES = {"scripted": "scripted_run_id", "model-driven": "model_driven_run_id"}


def _present(value):
    return value is not None and value != "" and value != [] and value != {}


def _number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _shared_preconditions(records, pair):
    scripted, model = records["scripted"], records["model-driven"]
    same = ("scenario_id", "contract_sha256", "scenario_intent", "evidence_requirements")
    per_run = ("input_profile", "environment_profile", "application_version", "policy_version")
    return (all(record.get("contract_sha256") == pair["contract_sha256"] for record in records.values())
            and all(_present(scripted.get(key)) and scripted.get(key) == model.get(key) for key in same)
            and all(_present(record.get(key)) for record in records.values() for key in per_run))


def _mode_measurements(records, _pair):
    def measured(record):
        cost = record.get("cost") or {}
        return (_present(record.get("outcome_status")) and isinstance(record.get("coverage"), dict)
                and _number(record.get("duration_seconds")) and _number(cost.get("compute_seconds"))
                and isinstance(record.get("execution_conditions"), dict)
                and isinstance(record.get("repetitions"), int) and record["repetitions"] >= 1
                and _present(record.get("uncertainty"))
                and not record.get("statistical_significance") and not record.get("production_reliability"))
    model = records["model-driven"].get("model") or {}
    return (all(measured(record) for record in records.values())
            and records["scripted"].get("run_id") != records["model-driven"].get("run_id")
            and "settings" in model and isinstance(model.get("identity_verified"), bool))


_PAIR_JUDGES = {"shared-comparison-preconditions": _shared_preconditions,
                "mode-specific-measurements": _mode_measurements}


def pair_observer(evidence_dir, contract=None):
    """Observe pair-level checks from the run records preserved under evidence_dir, for one exact pair only."""
    from pathlib import Path
    evidence_dir = Path(evidence_dir)
    if contract is None:
        from .environment import REPOSITORY_ROOT
        contract = json.loads((REPOSITORY_ROOT / "oracle" / "contracts" / "MATCH-001.json").read_text(encoding="utf-8"))
    by_evidence = {(check["surface"], check["evidence"]): check["id"]
                   for check in contract["checks"] if check["id"] in _PAIR_JUDGES}
    log_path = evidence_dir / "pair-observations.json"

    def observe(surface, evidence, pair):
        check_id = by_evidence.get((surface, evidence))
        if check_id is None:
            return None
        records = {}
        for mode, field in _MODES.items():
            path = evidence_dir / mode / "run-record.json"
            if not path.exists():
                return None
            record = json.loads(path.read_text(encoding="utf-8"))
            if record.get("mode") != mode or record.get("run_id") != pair.get(field):
                return None
            records[mode] = record
        value = bool(_PAIR_JUDGES[check_id](records, pair))
        log = json.loads(log_path.read_text(encoding="utf-8")) if log_path.exists() else {}
        log[check_id] = {"pair": pair, "value": value,
                         "sources": [f"{mode}/run-record.json" for mode in _MODES]}
        log_path.write_text(json.dumps(log, indent=2, sort_keys=True), encoding="utf-8")
        return {"value": value, "pair": dict(pair), "reference": f"pair-observations.json#{check_id}"}
    return observe