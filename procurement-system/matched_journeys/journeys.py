"""Supplier offer journeys and read-only observers over the real portal surfaces."""

import json

from oracle import InfrastructureFailure, JourneyIncomplete

from .environment import sha256

TENDER = "SYN-LIMIT-001"
OFFER_VERSION = "offer-A-match-v1"
OFFER_CONTENT = "MATCH001-SUPPLIER-A-OFFER-9C21"
OFFER_AMOUNT = "50500"
EVIDENCE_IDS = "evidence-A-match-spec,evidence-A-match-price"
SUPPLIER_A = "supplier-amber-pine"
SUPPLIER_B = "supplier-silver-birch"
OFFICER = "officer-case-001"
AUDITOR = "auditor-limit-001"
OFFERS_PATH = f"/supplier/cases/{TENDER}/offers"

# Task input shared by both modes. It names the prepared draft but never the checks or expected observations.
PERSONA = (
    "You are Mari Tamm, a fictional bid coordinator at the fictional supplier Amber Pine. "
    "You work only through the synthetic supplier portal tools you are given. All data is synthetic."
)
GOAL = (
    f"Submit Amber Pine's prepared draft offer {OFFER_VERSION} for the synthetic tender {TENDER}. "
    "The prepared supporting documents are evidence-A-match-spec and evidence-A-match-price. "
    "Review the draft in the portal before submitting it, and say when you have finished."
)
INPUT_PROFILE = "supplier-a-submit-prepared-draft:" + sha256(PERSONA + "\n" + GOAL)[:16]

SCRIPTED_STEPS = [
    {"method": "GET", "path": OFFERS_PATH},
    {"method": "POST", "path": OFFERS_PATH, "form": {
        "action_id": "match-scripted-01", "offer_version": OFFER_VERSION, "signed_version": OFFER_VERSION,
        "amount_eur": OFFER_AMOUNT, "evidence_ids": EVIDENCE_IDS, "confidential_content": OFFER_CONTENT,
    }},
]

# The secondary-confirmation boundary is an environment fixture, not an actor decision.
PORTAL_CONDITIONS = {"x-synthetic-secondary-confirmation": "positive"}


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


def _portal_step(session, step, transcript):
    if step["method"] == "GET":
        status, body = session.get(step["path"])
    else:
        status, body = session.post(step["path"], step["form"])
    transcript.append({"method": step["method"], "path": step["path"], "status": status,
                       "response_sha256": sha256(body)})
    if status >= 500:
        raise InfrastructureFailure(f"{step['method']} {step['path']} returned {status}")
    return status, body


def scripted_actor(env, transcript):
    def act(surface, steps):
        if surface != "supplier-portal":
            raise InfrastructureFailure(f"Unsupported actor surface {surface}")
        session = env.session(SUPPLIER_A, headers=PORTAL_CONDITIONS)
        for step in steps:
            status, _ = _portal_step(session, step, transcript)
            if status in (401, 403, 404):
                raise JourneyIncomplete(f"Portal refused {step['method']} {step['path']} with {status}")
        return {"job_exit_code": 0}
    return act


TOOLS = [
    {"type": "function", "function": {
        "name": "view_my_offers",
        "description": f"Open your organisation's offers page for tender {TENDER} in the supplier portal.",
        "parameters": {"type": "object", "properties": {}, "additionalProperties": False},
    }},
    {"type": "function", "function": {
        "name": "submit_offer",
        "description": ("Submit an offer version through the supplier portal. signed_version is the version you "
                        "approve with the portal's simulated (non-legal) signature."),
        "parameters": {"type": "object", "additionalProperties": False, "properties": {
            "offer_version": {"type": "string"}, "signed_version": {"type": "string"},
            "amount_eur": {"type": "integer"}, "evidence_ids": {"type": "array", "items": {"type": "string"}},
            "confidential_content": {"type": "string"},
        }, "required": ["offer_version", "signed_version", "amount_eur", "evidence_ids", "confidential_content"]},
    }},
]


class ModelUnavailable(Exception):
    """The configured model endpoint failed before the journey finished."""


def model_actor(env, client, transcript, usage, *, max_turns=8):
    def act(surface, persona, goal):
        if surface != "supplier-portal":
            raise InfrastructureFailure(f"Unsupported actor surface {surface}")
        session = env.session(SUPPLIER_A, headers=PORTAL_CONDITIONS)
        messages = [{"role": "system", "content": persona}, {"role": "user", "content": goal}]
        submissions = 0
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
                if name == "view_my_offers":
                    status, body = _portal_step(session, {"method": "GET", "path": OFFERS_PATH}, transcript)
                elif name == "submit_offer" and isinstance(args, dict):
                    submissions += 1
                    evidence = args.get("evidence_ids")
                    status, body = _portal_step(session, {"method": "POST", "path": OFFERS_PATH, "form": {
                        "action_id": f"match-model-{submissions:02d}",
                        "offer_version": str(args.get("offer_version", "")),
                        "signed_version": str(args.get("signed_version", "")),
                        "amount_eur": str(args.get("amount_eur", "")),
                        "evidence_ids": ",".join(evidence) if isinstance(evidence, list) else str(evidence or ""),
                        "confidential_content": str(args.get("confidential_content", "")),
                    }}, transcript)
                else:
                    status, body = 400, json.dumps({"error": f"unknown tool or invalid arguments: {name}"})
                messages.append({"role": "tool", "tool_call_id": call["id"],
                                 "content": json.dumps({"http_status": status, "body": body[:4000]})})
        raise JourneyIncomplete(f"Model did not finish within {max_turns} turns")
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
