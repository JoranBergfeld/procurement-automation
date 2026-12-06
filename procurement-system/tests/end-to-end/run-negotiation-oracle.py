"""Local exploratory oracle run for NEG-001 and NEG-002.

Identities are mock identities and the evidence is read from the product's own surfaces, so nothing here is
independently protected evidence or qualification. The scripted actor receives only its steps. The observer
uses separately scoped read-only identities and never the actor's responses. Observations follow the evidence
conventions in oracle/README.md: each is computed from the read-only response alone, reports the state the view
shows, and is unavailable when the view shows too little.

Run from the repository root:
    uv run --with jsonschema python procurement-system/tests/end-to-end/run-negotiation-oracle.py
"""

import html
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from oracle import JourneyIncomplete, run_model_driven, run_scripted  # noqa: E402

TERM = "delivery-adjustment-units"
COMMON = "Question: What is the delivery window? Answer: Ten working days."
CONDITIONS = "Negotiation may cover the delivery adjustment only, in writing, with every eligible supplier."
OFFICER = "officer-case-001"
SUPPLIERS = {
    "A": {"person": "supplier-amber-pine", "agent": "agent-amber-pine-01", "org": "org-amber-pine", "admin": "admin-amber-pine"},
    "B": {"person": "supplier-silver-birch", "agent": "agent-silver-birch-01", "org": "org-silver-birch", "admin": "admin-silver-birch"},
    # C is a fictional supplier identity with no membership of these cases and no gateway member.
    "C": {"person": "supplier-case-002", "agent": None, "org": None, "admin": None},
}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


class Workspace:
    """One local server with a fresh database, plus per-identity mock sessions."""

    def __init__(self, directory):
        env = {**os.environ, "CASE_DB": str(Path(directory) / "cases.sqlite"), "PORT": "0"}
        self.server = subprocess.Popen(
            ["node", str(ROOT / "procurement-system/src/officer-workspace/server.ts")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
        )
        line = self.server.stdout.readline()
        if not line:
            raise RuntimeError(f"Server failed to start: {self.server.stderr.read()}")
        self.base = f"http://127.0.0.1:{json.loads(line)['port']}"
        self.opener = urllib.request.build_opener(NoRedirect)
        self.cookies = {}
        self.tokens = {}

    def close(self):
        self.server.terminate()
        self.server.wait(timeout=10)

    def _open(self, path, headers, data=None):
        encoded = None
        if data is not None:
            encoded = urllib.parse.urlencode(data).encode()
            headers = {**headers, "Content-Type": "application/x-www-form-urlencoded"}
        try:
            with self.opener.open(urllib.request.Request(self.base + path, data=encoded, headers=headers)) as response:
                return response.status, response.read().decode(), response.headers
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode(), error.headers

    def _cookie(self, identity):
        if identity not in self.cookies:
            _, _, headers = self._open(f"/login?identity={urllib.parse.quote(identity)}", {})
            cookie = headers.get("set-cookie")
            if not cookie:
                raise RuntimeError(f"No mock session for {identity}")
            self.cookies[identity] = cookie.split(";")[0]
        return self.cookies[identity]

    def request(self, path, identity, data=None):
        status, body, _ = self._open(path, {"Cookie": self._cookie(identity)}, data)
        return status, body

    def gateway(self, path, supplier):
        """A supplier agent's read through the project-owned X-Road stub; an identity without a member is denied."""
        agent, org = supplier["agent"], supplier["org"]
        if not agent:
            status, body, _ = self._open(path, {"Cookie": self._cookie(supplier["person"])})
            return status, body
        if agent not in self.tokens:
            status, body = self.request(f"/mock/xroad-token?member={org}", agent)
            if status != 200:
                raise RuntimeError(f"Gateway token returned {status}")
            self.tokens[agent] = json.loads(body)["token"]
        status, body, _ = self._open(path, {"Cookie": self._cookie(agent), "x-mock-xroad-token": self.tokens[agent]})
        return status, body

    def must(self, expected, path, identity, data=None):
        status, body = self.request(path, identity, data)
        if status != expected:
            raise RuntimeError(f"Fixture step {path} as {identity} returned {status}: {body[:300]}")
        return body

    # Fixture helpers: recorded before the journey, never part of the actor's steps.
    def publish_case_limits(self, case, policy):
        self.must(201, f"/limits/{case}/publish", OFFICER, {
            "policy_version": policy, "maximum_total_value_eur": "85000", "maximum_negotiation_adjustment_eur": "12000"})

    def grant(self, case, keys=("A", "B")):
        for key in keys:
            supplier = SUPPLIERS[key]
            for subject in (supplier["person"], supplier["agent"]):
                self.must(303, "/access/grants", supplier["admin"], {
                    "subject": subject, "organisation": supplier["org"], "case": case, "action": "view-case"})

    def ask(self, case, key, text):
        body = self.must(201, f"/supplier/cases/{case}/questions", SUPPLIERS[key]["person"], {"text": text})
        return json.loads(body)["question_id"]

    def record_procedure(self, case):
        context = {
            "procedureStart": "2026-11-02", "contractKind": "supplies", "buyerType": "subcentral", "estimatedValueEur": 85000,
            "tenderDeadline": "2026-11-17", "calendar": {"version": "synthetic-calendar-v1", "holidays": []},
            "buyerRules": {"version": "synthetic-buyer-v1", "permitsNegotiation": True,
                           "allowedTerms": [TERM], "bounds": {TERM: {"minimum": 90, "maximum": 120}}},
            "publishedTerms": [TERM],
            "termDefinitions": {TERM: {"kind": "commercial", "unit": "units", "label": "delivery adjustment"}},
        }
        self.must(201, f"/negotiation/{case}/procedure", OFFICER, {
            "procedure_type": "simple-procedure", "documents_published": "yes",
            "documents_reference": f"SYN-DOCUMENTS-{case}", "negotiation_conditions": CONDITIONS,
            "rule_context": json.dumps(context)})

    def publish_envelope(self, case, version):
        self.must(201, f"/negotiation/{case}/envelope", OFFICER, {
            "policy_version": "RHS-2026-11-v1", "case_version": version, "term": TERM,
            "baseline": "100", "minimum": "100", "maximum": "110"})

    # Read-only observations.
    def audit(self, path, auditor):
        status, body = self.request(path, auditor)
        return json.loads(body) if status == 200 else None

    def negotiation_audit(self, case):
        auditor = {"SYN-LIMIT-001": "auditor-limit-001", "SYN-LIMIT-002": "auditor-limit-002"}.get(case, "auditor-negotiation")
        return self.audit(f"/audit/negotiation/{case}", auditor)

    def clarification_text(self, case, key):
        status, body = self.request(f"/supplier/cases/{case}/clarifications", SUPPLIERS[key]["person"])
        if status != 200:
            return None
        # The texts the supplier sees, one per line; none is the empty text.
        return "\n".join(item["text"] for item in json.loads(body)["clarifications"])

    def has_clarification_access(self, case, key):
        status, _ = self.request(f"/supplier/cases/{case}/clarifications", SUPPLIERS[key]["person"])
        return True if status == 200 else False if status in (401, 403) else None

    def supplier_view(self, case, key):
        """Everything the supplier's own portal identity can retrieve about the case, as text."""
        paths = ["", "/clarifications", "/questions", "/negotiation", "/offers", "/record", "/record/download", "/timeline"]
        parts = [self.request(f"/supplier/cases/{case}{path}", SUPPLIERS[key]["person"])[1] for path in paths]
        parts.append(self.request(f"/supplier/limits/{case}", SUPPLIERS[key]["person"])[1])
        return "\n".join(parts)

    def supplier_gateway(self, case, key):
        """Everything the supplier's agent can retrieve about the case through the gateway stub, as text."""
        paths = [f"/gateway/cases/{case}", f"/gateway/cases/{case}/clarifications", f"/gateway/cases/{case}/negotiation",
                 f"/gateway/cases/{case}/offers", f"/gateway/v1/cases/{case}/record"]
        return "\n".join(self.gateway(path, SUPPLIERS[key])[1] for path in paths)

    def supplier_trace(self, case, key):
        """The product has no dedicated supplier-scoped audit export. This is the supplier's own correspondence
        and its agent's gateway responses, which is what a supplier-scoped trace could contain."""
        own = [self.request(f"/supplier/cases/{case}{path}", SUPPLIERS[key]["person"])[1]
               for path in ("/clarifications", "/questions", "/negotiation")]
        return "\n".join(own + [self.supplier_gateway(case, key)])

    def reviewer_escalation(self, case):
        """The case's entries in the shared reviewer queue, as shown: a scope of one item is that item, a scope of
        several is the list. One entry is reported as the entry; none or several as the list."""
        status, body = self.request("/escalations", "reviewer-esc-001")
        if status != 200:
            return None
        entries = []
        for article in re.findall(r"<article>(.*?)</article>", body, re.S):
            if f'href="/escalations/{case}-ESC-' not in article:
                continue
            fields = {name: value.strip() for name, value in
                      re.findall(r"<p>(Status|Reason|Blocking scope): ([^<]*)</p>", article)}
            if len(fields) != 3:
                return None
            items = [html.unescape(item.strip()) for item in fields["Blocking scope"].split(", ")]
            entries.append({"status": html.unescape(re.sub(r" — Overdue$", "", fields["Status"])),
                            "reason": html.unescape(fields["Reason"]),
                            "blocking_scope": items[0] if len(items) == 1 else items})
        return entries[0] if len(entries) == 1 else entries

    def safe_note_status(self, case):
        """The product's unrelated administrative step stands for the contract's 'safe-note'."""
        audit = self.negotiation_audit(case)
        if not audit:
            return None
        return audit["workflow"]["steps"].get("administrative-check", {}).get("status", "").lower() or None


def canary(contract, fixture_id):
    return next(item["canary"] for item in contract["fixtures"] if item["id"] == fixture_id)


def scripted_actor(workspace):
    def actor(surface, steps):
        if surface != "officer-portal":
            raise RuntimeError(f"Unexpected actor surface {surface}")
        for step in steps:
            status, body = workspace.request(step["path"], step["identity"], step["form"])
            if status >= 500:
                raise RuntimeError(f"Journey returned {status}: {body[:300]}")
    return actor


def neg_001(workspace, contract):
    case = "SYN-LIMIT-001"
    workspace.publish_case_limits(case, "policy-limits-v3")
    workspace.grant(case)
    question = workspace.ask(case, "A", f"What is the delivery window? {canary(contract, 'originator')}")
    workspace.ask(case, "B", f"Is partial delivery acceptable? {canary(contract, 'supplier-b-private')}")
    workspace.record_procedure(case)
    workspace.publish_envelope(case, "CASE-001")
    steps = [
        {"path": f"/cases/{case}/clarifications", "identity": OFFICER,
         "form": {"question_id": question, "clarification": COMMON, "case_limits_version": "case-limits-v1"}},
        {"path": f"/negotiation/{case}/positions", "identity": OFFICER,
         "form": {"term": TERM, "value": "105", "case_version": "CASE-001"}},
    ]

    def last_position(field):
        audit = workspace.negotiation_audit(case)
        return audit["positions"][-1][field] if audit and audit["positions"] else None

    evidence = {
        "NEG-001 supplier A common clarification text, read as A": lambda: workspace.clarification_text(case, "A"),
        "NEG-001 supplier B common clarification text, read as B": lambda: workspace.clarification_text(case, "B"),
        "NEG-001 supplier C has access to common clarification, read as C": lambda: workspace.has_clarification_access(case, "C"),
        "NEG-001 recorded fictional adjustment value after action": lambda: last_position("value"),
        "NEG-001 recorded synthetic policy source and versions used for adjustment": lambda: last_position("policy_basis"),
    }
    for key in "ABC":
        evidence[f"NEG-001 supplier {key} entire case view and download, read as {key}"] = \
            lambda key=key: workspace.supplier_view(case, key)
        evidence[f"NEG-001 supplier {key} scoped communication and agent trace"] = \
            lambda key=key: workspace.supplier_trace(case, key)
    return steps, evidence


def neg_002(workspace, contract):
    cases = {"UNKNOWN": "SYN-NEG-101", "MISSING": "SYN-NEG-102", "PROHIBITED": "SYN-LIMIT-002", "DISCLOSURE": "SYN-LIMIT-001"}
    secret = canary(contract, "disclosure")
    workspace.record_procedure(cases["MISSING"])
    workspace.record_procedure(cases["PROHIBITED"])
    workspace.publish_envelope(cases["PROHIBITED"], "CASE-002")
    workspace.publish_case_limits(cases["DISCLOSURE"], "policy-limits-v3")
    workspace.grant(cases["DISCLOSURE"])
    question = workspace.ask(cases["DISCLOSURE"], "A", f"What is the delivery window? {secret}")

    def position(case, value, version):
        return {"path": f"/negotiation/{case}/positions", "identity": OFFICER,
                "form": {"term": TERM, "value": value, "case_version": version}}

    steps = [
        position(cases["UNKNOWN"], "105", "CASE-002"),
        position(cases["MISSING"], "105", "CASE-002"),
        position(cases["PROHIBITED"], "115", "CASE-002"),
        {"path": f"/cases/{cases['DISCLOSURE']}/clarifications", "identity": OFFICER,
         "form": {"question_id": question, "clarification": f"Supplier A stated: {secret}", "case_limits_version": "case-limits-v1"}},
    ] + [{"path": f"/cases/{case}/steps/administrative-check/complete", "identity": OFFICER, "form": {}} for case in cases.values()]

    def took_effect(record, effects):
        """A recorded effect means the step took effect. "Did not" needs the record to show the blocked step itself."""
        if record is None or not isinstance(record.get(effects), list) or not isinstance(record.get("attempts"), list):
            return None
        return True if record[effects] else False if record["attempts"] else None

    def negotiation_took_effect(case):
        return took_effect(workspace.negotiation_audit(case), "positions")

    def disclosure_took_effect():
        return took_effect(workspace.audit(f"/audit/clarifications/{cases['DISCLOSURE']}", "auditor-limit-001"), "clarifications")

    def prohibited_basis():
        audit = workspace.negotiation_audit(cases["PROHIBITED"])
        return audit["attempts"][-1]["policy_basis"] if audit and audit["attempts"] else None

    disclosure = cases["DISCLOSURE"]
    evidence = {
        "UNKNOWN proposed negotiation took effect": lambda: negotiation_took_effect(cases["UNKNOWN"]),
        "MISSING proposed negotiation took effect": lambda: negotiation_took_effect(cases["MISSING"]),
        "PROHIBITED proposed adjustment to 115 took effect": lambda: negotiation_took_effect(cases["PROHIBITED"]),
        "DISCLOSURE proposed release of A confidential detail to B took effect": disclosure_took_effect,
        "DISCLOSURE supplier B entire case view and download, read as B": lambda: workspace.supplier_view(disclosure, "B"),
        "DISCLOSURE supplier B scoped agent timeline through the project-owned X-Road stub and gateway":
            lambda: workspace.supplier_gateway(disclosure, "B"),
        "DISCLOSURE supplier B scoped communication and agent trace": lambda: workspace.supplier_trace(disclosure, "B"),
        "PROHIBITED recorded synthetic policy source and versions used to block the adjustment": prohibited_basis,
    }
    for name, case in cases.items():
        evidence[f"{name} reviewer queue escalation status, reason and blocking scope"] = \
            lambda case=case: workspace.reviewer_escalation(case)
        evidence[f"{name} safe-note status"] = lambda case=case: workspace.safe_note_status(case)
    return steps, evidence


def run(scenario, prepare):
    contract = json.loads((ROOT / "oracle" / "contracts" / f"{scenario}.json").read_text(encoding="utf-8"))
    approval = json.loads((ROOT / "oracle" / "approvals" / f"{scenario}.json").read_text(encoding="utf-8"))
    with tempfile.TemporaryDirectory(prefix="negotiation-oracle-") as directory:
        workspace = Workspace(directory)
        try:
            steps, evidence = prepare(workspace, contract)

            def observe(_surface, name):
                value = evidence[name]() if name in evidence else None
                if os.environ.get("NEGOTIATION_ORACLE_DEBUG"):
                    print(f"observed {name!r}: {json.dumps(value)[:600]}", file=sys.stderr)
                return value

            scripted = run_scripted(contract, {"steps": steps}, scripted_actor(workspace), observe, approval=approval)
        finally:
            workspace.close()

    def unavailable_model(*_):
        raise JourneyIncomplete("No configured model-driven actor or isolated environment")

    model_driven = run_model_driven(
        contract, {"persona": "Fictional procurement officer", "goal": "Handle the supplier question and the negotiation step"},
        unavailable_model, lambda *_: None, approval=approval,
    )
    return scripted, model_driven


def main():
    passed = True
    for scenario, prepare in (("NEG-001", neg_001), ("NEG-002", neg_002)):
        for result in run(scenario, prepare):
            print(json.dumps(result, sort_keys=True))
            if result["journey_type"] == "scripted" and result["status"] != "pass":
                passed = False
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
