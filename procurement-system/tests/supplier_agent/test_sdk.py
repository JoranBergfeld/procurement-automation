import asyncio
import http.client
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "supplier-sdk"))
from procurement_supplier_sdk import GatewayError, SupplierClient


class SupplierAgentTests(unittest.TestCase):
    def setUp(self):
        self.server = subprocess.Popen(
            ["node", "src/officer-workspace/server.ts"], cwd=ROOT,
            env={**os.environ, "PORT": "0", "HARNESS_PORT": "0", "CASE_DB": ":memory:"},
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        self.port = json.loads(self.server.stdout.readline())["harness_port"]
        self.base = f"http://127.0.0.1:{self.port}"
        self.addCleanup(self.stop_server)

    def stop_server(self):
        self.server.terminate()
        self.server.wait(timeout=5)
        self.server.stdout.close()

    def request(self, path, cookie=None, data=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        request_headers = dict(headers or {})
        if cookie:
            request_headers["Cookie"] = cookie
        if data is not None:
            request_headers["Content-Type"] = "application/x-www-form-urlencoded"
        conn.request("POST" if data is not None else "GET", path,
                     body=urlencode(data) if data is not None else None, headers=request_headers)
        response = conn.getresponse()
        body = response.read().decode()
        result = response.status, {key.lower(): value for key, value in response.getheaders()}, body
        conn.close()
        return result

    def login(self, identity):
        status, headers, _ = self.request("/login?" + urlencode({"identity": identity}))
        self.assertEqual(status, 303)
        return headers["set-cookie"].split(";")[0]

    def assignment(self, operation, subject, organisation, case, action="view-case"):
        admin = self.login({"org-amber-pine": "admin-amber-pine",
                            "org-silver-birch": "admin-silver-birch"}[organisation])
        status, _, _ = self.request("/access/" + operation, admin, {
            "subject": subject, "organisation": organisation, "case": case, "action": action,
        })
        self.assertEqual(status, 303)

    def grant(self, subject, organisation, case, action="view-case"):
        self.assignment("grants", subject, organisation, case, action)

    def client(self, identity, member):
        cookie = self.login(identity)
        _, _, body = self.request("/mock/xroad-token?" + urlencode({"member": member}), cookie)
        return SupplierClient(self.base, cookie.split("=", 1)[1], json.loads(body)["token"])

    def test_scoped_agent_read_matches_independent_supplier_view_and_audit(self):
        self.grant("agent-amber-pine-01", "org-amber-pine", "tender-amber-17")
        self.grant("supplier-amber-pine", "org-amber-pine", "tender-amber-17")
        result = self.client("agent-amber-pine-01", "org-amber-pine").read_tender("tender-amber-17")
        self.assertEqual(result, "SYNTH-amber-private-offer-7f2c91")
        status, _, portal = self.request("/supplier/cases/tender-amber-17", self.login("supplier-amber-pine"))
        self.assertEqual((status, portal), (200, result))
        status, _, audit = self.request("/access/audit", self.login("admin-amber-pine"))
        self.assertEqual(status, 200)
        self.assertTrue(any(event["actor"] == "agent-amber-pine-01"
                            and event["case_id"] == "tender-amber-17"
                            and event["action"] == "view-case"
                            and event["result"] == "allowed"
                            for event in json.loads(audit)["events"]))

    def test_scoped_sdk_submission_does_not_require_reference_agent_approval(self):
        self.grant("agent-amber-pine-01", "org-amber-pine", "SYN-LIMIT-001", "submit-offer")
        status, _, limits = self.request("/limits/SYN-LIMIT-001/publish", self.login("officer-case-001"), {
            "policy_version": "policy-limits-v3",
            "maximum_total_value_eur": "85000",
            "maximum_negotiation_adjustment_eur": "12000",
        })
        self.assertEqual(status, 201, limits)
        client = self.client("agent-amber-pine-01", "org-amber-pine")
        result = client.submit_offer(
            "SYN-LIMIT-001",
            action_id="submit-A-sdk-01",
            offer_version="offer-A-v1",
            signed_version="offer-A-v1",
            amount_eur=50000,
            evidence_ids=["evidence-A-v1-spec", "evidence-A-v1-price"],
            confidential_content="SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4",
            simulated_confirmation="positive",
        )
        self.assertEqual(result["status"], "accepted")
        self.assertEqual(result["signature_mode"], "simulated")
        self.assertEqual(result["secondary_confirmation"], "positive-simulated")
        self.assertTrue(result["confirmation_within_timeout"])
        failed = client.withdraw_offer(
            "SYN-LIMIT-001", action_id="withdraw-A-sdk-01", offer_version="offer-A-v1",
            simulated_confirmation="late",
        )
        self.assertEqual(failed["status"], "retryable-failure")
        self.assertEqual(client.withdraw_offer(
            "SYN-LIMIT-001", action_id="withdraw-A-sdk-01", offer_version="offer-A-v1",
            simulated_confirmation="positive",
        )["status"], "retryable-failure")
        self.assertEqual(client.withdraw_offer(
            "SYN-LIMIT-001", action_id="withdraw-A-sdk-02", offer_version="offer-A-v1",
            simulated_confirmation="positive",
        )["status"], "accepted")
        with self.assertRaises(ValueError):
            client.submit_offer(
                "SYN-LIMIT-001", action_id="submit-A-sdk-02", offer_version="offer-A-v1",
                signed_version="offer-A-v1", amount_eur=50000, evidence_ids=["evidence-A-v1-spec"],
                confidential_content="synthetic", simulated_confirmation="actual-geo-confirmed",
            )

    def test_denials_recheck_authority_and_never_expose_other_supplier_canary(self):
        amber = "org-amber-pine"
        silver = "org-silver-birch"
        agent_a, agent_b = "agent-amber-pine-01", "agent-silver-birch-01"
        tender_a, tender_b = "tender-amber-17", "tender-silver-44"
        self.grant(agent_a, amber, tender_a)
        self.grant(agent_b, silver, tender_b)
        self.grant("supplier-silver-birch", silver, tender_b)
        client_a = self.client(agent_a, amber)
        client_b = self.client(agent_b, silver)
        self.assertEqual(client_b.read_tender(tender_b), "SYNTH-silver-private-offer-4bd803")

        with self.assertRaises(GatewayError) as mismatch:
            self.client(agent_a, silver).read_tender(tender_a)
        self.assertEqual(mismatch.exception.status, 403)
        with self.assertRaises(GatewayError) as cross:
            client_b.read_tender(tender_a)
        self.assertEqual(cross.exception.status, 403)
        status, _, direct = self.request("/cases/" + tender_a, self.login(agent_a))
        self.assertEqual(status, 403)
        self.assertNotIn("SYNTH-amber-private-offer-7f2c91", direct)
        self.assignment("revoke", agent_a, amber, tender_a)
        with self.assertRaises(GatewayError) as revoked:
            client_a.read_tender(tender_a)
        self.assertEqual(revoked.exception.status, 403)
        status, _, portal = self.request("/supplier/cases/" + tender_b, self.login("supplier-silver-birch"))
        self.assertEqual(status, 200)
        self.assertIn("SYNTH-silver-private-offer-4bd803", portal)
        self.assertNotIn("SYNTH-amber-private-offer-7f2c91", portal)
        status, _, audit = self.request("/access/audit", self.login("admin-amber-pine"))
        self.assertEqual(status, 200)
        decisions = [event for event in json.loads(audit)["events"]
                     if event["actor"] == agent_a and event["event"] == "authorization"]
        self.assertEqual([event["reason"] for event in decisions], ["member-mismatch", "revoked"])
        self.assertTrue(all(event["result"] == "denied" for event in decisions))

    def test_scoped_record_uses_gateway_and_rechecks_assignment(self):
        organisation = "org-amber-pine"
        agent = "agent-amber-pine-01"
        self.grant(agent, organisation, "case-a", "view-timeline")
        client = self.client(agent, organisation)
        record = client.read_record("case-a")
        self.assertEqual(record["scope"], "case-a/supplier-a")
        self.assertEqual(record["events"][-1]["corrects"], "original-a")
        self.assertNotIn("TRANS001-C-PROTECTED-8f52", json.dumps(record))
        with self.assertRaises(GatewayError):
            client.read_record("case-t")
        self.assignment("revoke", agent, organisation, "case-a", "view-timeline")
        with self.assertRaises(GatewayError):
            client.read_record("case-a")
        with self.assertRaises(ValueError):
            client.read_record("../case-a")

    def test_interface_versions_and_untrusted_identifiers_fail_closed(self):
        with self.assertRaises(ValueError):
            SupplierClient(self.base, "agent", "member", interface_version="v2")
        with self.assertRaises(ValueError):
            SupplierClient("https://example.com", "agent", "member")
        client = self.client("agent-amber-pine-01", "org-amber-pine")
        with self.assertRaises(ValueError):
            client.read_tender("../supplier/cases/tender-amber-17")
        cookie = self.login("agent-amber-pine-01")
        _, _, body = self.request("/mock/xroad-token?member=org-amber-pine", cookie)
        status, _, body = self.request("/gateway/v2/cases/tender-amber-17", cookie,
                                      headers={"x-mock-xroad-token": json.loads(body)["token"]})
        self.assertNotEqual(status, 200)
        self.assertNotIn("SYNTH-amber-private-offer-7f2c91", body)

    def test_gateway_redirect_cannot_trigger_direct_fallback(self):
        requests = []

        class Redirect(BaseHTTPRequestHandler):
            def do_GET(self):
                requests.append(self.path)
                self.send_response(302)
                self.send_header("Location", "/cases/tender-amber-17")
                self.end_headers()

            def log_message(self, *_):
                pass

        server = HTTPServer(("127.0.0.1", 0), Redirect)
        thread = threading.Thread(target=server.serve_forever)
        thread.start()
        try:
            client = SupplierClient(f"http://127.0.0.1:{server.server_port}", "agent", "member")
            with self.assertRaises(GatewayError) as rejected:
                client.read_tender("tender-amber-17")
            self.assertEqual(rejected.exception.status, 302)
            self.assertEqual(requests, ["/gateway/v1/cases/tender-amber-17"])
        finally:
            server.shutdown()
            thread.join()
            server.server_close()

    @unittest.skipUnless(importlib.util.find_spec("agent_framework"), "optional Microsoft Agent Framework not installed")
    def test_framework_tool_invokes_the_same_scoped_sdk(self):
        from agent_framework import tool

        self.grant("agent-amber-pine-01", "org-amber-pine", "tender-amber-17")
        client = self.client("agent-amber-pine-01", "org-amber-pine")

        @tool
        def read_tender(tender_id: str) -> str:
            """Read an assigned synthetic tender."""
            return client.read_tender(tender_id)

        result = asyncio.run(read_tender.invoke(
            arguments={"tender_id": "tender-amber-17"}, skip_parsing=True))
        self.assertEqual(result, "SYNTH-amber-private-offer-7f2c91")
        with self.assertRaises(Exception):
            asyncio.run(read_tender.invoke(
                arguments={"tender_id": "tender-silver-44"}, skip_parsing=True))


if __name__ == "__main__":
    unittest.main()
