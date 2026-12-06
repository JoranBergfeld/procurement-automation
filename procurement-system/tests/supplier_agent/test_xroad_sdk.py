import base64
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import sys
import time
import unittest
import uuid
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "supplier-sdk"))

CONFIG = json.loads(os.environ["XROAD_TEST_CONFIG"]) if "XROAD_TEST_CONFIG" in os.environ else None
if CONFIG:
    from cryptography.hazmat.primitives import serialization
    from procurement_supplier_sdk.xroad import XRoadSupplierClient, XRoadVerificationError


@unittest.skipUnless(CONFIG, "requires the local X-Road test stand-in and the xroad SDK extra")
class XRoadSdkTests(unittest.TestCase):
    def client(self, **overrides):
        config = {
            "service_id": CONFIG["serviceId"], "client_id": CONFIG["clientId"], "agent_id": CONFIG["agentId"],
            "signing_key_id": CONFIG["keyId"], "signing_key_file": CONFIG["signingKeyFile"],
            "server_key_id": "buyer-key", "server_public_key_file": CONFIG["serverPublicKeyFile"],
            "ca_file": CONFIG["caFile"], "tls_cert_file": CONFIG["tlsCertFile"],
            "tls_key_file": CONFIG["tlsKeyFile"], "receipt_db": CONFIG["receiptDb"],
        }
        config.update(overrides)
        return XRoadSupplierClient(CONFIG["url"], **config)

    def test_external_client_exchange_and_persistent_receipts(self):
        client = self.client()
        self.assertEqual(client.agent_card()["name"], "Procurement buyer agent")
        question = client.ask_question("SYN-LIMIT-001", "What is the delivery window? SDK-SYNTHETIC")
        self.assertEqual(question["status"]["state"], "TASK_STATE_COMPLETED")
        self.assertEqual(client.get_task(question["id"]), question)
        clarifications = client.read_clarifications("SYN-LIMIT-001")
        self.assertIn("Ten working days", json.dumps(clarifications))
        negotiation = client.read_negotiation("SYN-LIMIT-001")
        self.assertIn("105 units", json.dumps(negotiation))
        offer = client.submit_offer(
            "SYN-LIMIT-002", action_id="xroad-sdk-offer-C", offer_version="offer-C-v2", amount_eur=53000,
            evidence_ids=["evidence-C-v2-spec", "evidence-C-v2-price"],
            confidential_content="SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73",
        )
        self.assertEqual(offer["artifacts"][0]["parts"][0]["data"]["signature_mode"], "jws-ed25519")
        with sqlite3.connect(CONFIG["receiptDb"]) as db:
            rows = db.execute("SELECT request_jws, response_jws, verification FROM a2a_sdk_exchanges").fetchall()
        self.assertGreaterEqual(len(rows), 6)
        self.assertTrue(all(request and response and status == "verified" for request, response, status in rows))

    def test_wrong_provider_key_is_rejected_and_recorded(self):
        client = self.client(server_public_key_file=CONFIG["wrongPublicKeyFile"])
        with self.assertRaisesRegex(XRoadVerificationError, "invalid-signature"):
            client.agent_card()
        with sqlite3.connect(CONFIG["receiptDb"]) as db:
            self.assertEqual(db.execute("SELECT verification FROM a2a_sdk_exchanges ORDER BY rowid DESC LIMIT 1")
                             .fetchone()[0], "invalid-signature")

    def test_every_sdk_message_path_signs_requests_and_rejects_unsigned_answers(self):
        supplier_key = serialization.load_pem_private_key(Path(CONFIG["signingKeyFile"]).read_bytes(), None).public_key()
        sent = []

        class Connection:
            def __init__(self, *args, **kwargs):
                pass

            def request(self, method, path, body, headers):
                header, payload, signature = body.decode().split(".")
                supplier_key.verify(base64.urlsafe_b64decode(signature + "=="), f"{header}.{payload}".encode())
                claims = json.loads(base64.urlsafe_b64decode(payload + "=="))
                self_outer.assertEqual(method, "POST")
                self_outer.assertEqual(path, f"/r1/{CONFIG['serviceId']}/rpc")
                self_outer.assertEqual(headers["Content-Type"], "application/jose")
                self_outer.assertEqual(claims["iss"], CONFIG["clientId"])
                self_outer.assertEqual(claims["sub"], CONFIG["agentId"])
                self_outer.assertEqual(claims["aud"], CONFIG["serviceId"])
                sent.append(claims["rpc"])

            def getresponse(self):
                class Response:
                    status = 200

                    def read(self, limit):
                        return b'{"jsonrpc":"2.0","result":{"task":{}}}'

                return Response()

            def close(self):
                pass

        self_outer = self
        client = self.client(receipt_db=CONFIG["receiptDb"] + ".unsigned-paths")
        calls = [
            ("agent card", lambda: client.agent_card()),
            ("task", lambda: client.get_task(str(uuid.uuid4()))),
            ("message", lambda: client.send_message("SYN-LIMIT-001", "clarification.list", {})),
            ("question", lambda: client.ask_question("SYN-LIMIT-001", "SYNTHETIC question")),
            ("clarifications", lambda: client.read_clarifications("SYN-LIMIT-001")),
            ("negotiation", lambda: client.read_negotiation("SYN-LIMIT-001")),
            ("offer", lambda: client.submit_offer(
                "SYN-LIMIT-001", action_id="sdk-signing-path", offer_version="offer-v1", amount_eur=1,
                evidence_ids=["evidence-v1"], confidential_content="SYNTHETIC offer",
            )),
        ]
        with patch("procurement_supplier_sdk.xroad.http.client.HTTPSConnection", Connection):
            for name, call in calls:
                with self.subTest(path=name):
                    with self.assertRaisesRegex(XRoadVerificationError, "unsigned-or-malformed"):
                        call()
        self.assertEqual(len(sent), len(calls), "there must be no unsigned retry or fallback")
        with sqlite3.connect(CONFIG["receiptDb"] + ".unsigned-paths") as db:
            for request in sent:
                row = db.execute("SELECT response_jws, verification FROM a2a_sdk_exchanges WHERE request_id = ?",
                                 (request["id"],)).fetchone()
                self.assertEqual(row[1], "unsigned-or-malformed")
                self.assertIn('"jsonrpc"', row[0])

    def test_signed_response_replay_is_rejected_even_when_bound_to_the_new_request(self):
        client = self.client()
        private_key = serialization.load_pem_private_key(Path(CONFIG["serverPrivateKeyFile"]).read_bytes(), None)
        response_id = str(uuid.uuid4())

        def encoded(value):
            return base64.urlsafe_b64encode(value).rstrip(b"=").decode()

        class FakeConnection:
            def __init__(self, *args, **kwargs):
                pass

            def request(self, method, path, body, headers):
                self.body = body

            def getresponse(self):
                request = self.body.decode()
                payload = json.loads(base64.urlsafe_b64decode(request.split(".")[1] + "=="))
                now = int(time.time())
                header = encoded(json.dumps({"alg": "EdDSA", "typ": "application/vnd.procurement-a2a+jws",
                                             "kid": "buyer-key"}, separators=(",", ":")).encode())
                claims = encoded(json.dumps({
                    "iss": CONFIG["serviceId"], "sub": "procurement-buyer-agent", "aud": CONFIG["clientId"],
                    "jti": response_id, "iat": now, "exp": now + 300, "a2aVersion": "1.0",
                    "requestSha256": hashlib.sha256(self.body).hexdigest(), "httpStatus": 200,
                    "rpc": {"jsonrpc": "2.0", "id": payload["rpc"]["id"], "result": {"name": "buyer"}},
                }, separators=(",", ":")).encode())
                value = f"{header}.{claims}"
                compact = f"{value}.{encoded(private_key.sign(value.encode()))}".encode()

                class Response:
                    status = 200

                    def read(self, limit):
                        return compact

                return Response()

            def close(self):
                pass

        with patch("procurement_supplier_sdk.xroad.http.client.HTTPSConnection", FakeConnection):
            self.assertEqual(client.agent_card()["name"], "buyer")
            with self.assertRaisesRegex(XRoadVerificationError, "replayed-response"):
                client.agent_card()
        with sqlite3.connect(CONFIG["receiptDb"]) as db:
            self.assertEqual(db.execute("SELECT verification FROM a2a_sdk_exchanges ORDER BY rowid DESC LIMIT 1")
                             .fetchone()[0], "replayed-response")


if __name__ == "__main__":
    unittest.main()
