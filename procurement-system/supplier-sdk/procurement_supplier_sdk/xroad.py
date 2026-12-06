"""Signed synchronous A2A profile through a supplier's X-Road Security Server."""

import base64
import hashlib
import http.client
import json
import re
import sqlite3
import ssl
import time
import uuid
from pathlib import Path
from urllib.parse import quote, urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

_SIGNATURE_TYPE = "application/vnd.procurement-a2a+jws"
_PART = re.compile(r"[A-Za-z0-9._-]{1,128}\Z")
_AGENT = re.compile(r"[a-z0-9][a-z0-9-]{0,79}\Z")
_B64 = re.compile(r"[A-Za-z0-9_-]+\Z")
_MAX_RESPONSE = 128 * 1024


class XRoadError(Exception):
    """A signed exchange failed, was rejected, or could not be verified."""


class XRoadVerificationError(XRoadError):
    pass


class XRoadTransportError(XRoadError):
    pass


class XRoadGatewayError(XRoadError):
    def __init__(self, status: int, response: dict):
        self.status = status
        self.response = response
        super().__init__(f"X-Road adapter rejected the request (HTTP {status})")


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _decode(value: str) -> bytes:
    if not _B64.fullmatch(value):
        raise XRoadVerificationError("malformed-envelope")
    try:
        decoded = base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)
    except ValueError as error:
        raise XRoadVerificationError("malformed-envelope") from error
    if _b64(decoded) != value:
        raise XRoadVerificationError("malformed-envelope")
    return decoded


def _object(data: bytes) -> dict:
    try:
        value = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise XRoadVerificationError("malformed-envelope") from error
    if not isinstance(value, dict):
        raise XRoadVerificationError("malformed-envelope")
    return value


def _identifier(value: str, lengths: tuple[int, ...]) -> bool:
    parts = value.split("/")
    return len(parts) in lengths and all(_PART.fullmatch(part) for part in parts)


def _uuid4(value: object) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = uuid.UUID(value)
    except ValueError:
        return False
    return parsed.version == 4 and str(parsed) == value


class XRoadSupplierClient:
    """Use a pinned agent key and mTLS to a supplier-controlled Security Server.

    The receipt database contains procurement messages and must be protected by the caller.
    This prototype is for synthetic data until the documented live-use gates are met.
    """

    def __init__(
        self, security_server_url: str, *, service_id: str, client_id: str, agent_id: str,
        signing_key_id: str, signing_key_file: str, server_key_id: str, server_public_key_file: str,
        ca_file: str, tls_cert_file: str, tls_key_file: str, receipt_db: str, timeout: float = 30,
    ):
        origin = urlsplit(security_server_url)
        if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password or
                origin.path not in ("", "/") or origin.query or origin.fragment):
            raise ValueError("The Security Server must be an HTTPS origin")
        if (not _identifier(service_id, (5,)) or not _identifier(client_id, (3, 4)) or
                not _AGENT.fullmatch(agent_id) or not _PART.fullmatch(signing_key_id) or
                not _PART.fullmatch(server_key_id)):
            raise ValueError("Invalid service, member, agent, or key identifier")
        if not receipt_db or receipt_db == ":memory:":
            raise ValueError("A persistent receipt database is required")
        if timeout <= 0:
            raise ValueError("Timeout must be positive")

        private_key = serialization.load_pem_private_key(Path(signing_key_file).read_bytes(), password=None)
        public_key = serialization.load_pem_public_key(Path(server_public_key_file).read_bytes())
        if not isinstance(private_key, Ed25519PrivateKey) or not isinstance(public_key, Ed25519PublicKey):
            raise ValueError("Application signing keys must be Ed25519")
        self._private = private_key
        self._public = public_key
        self._host = origin.hostname
        self._port = origin.port or 443
        self._service = service_id
        self._client = client_id
        self._agent = agent_id
        self._key_id = signing_key_id
        self._server_key_id = server_key_id
        self._timeout = timeout
        self._db = receipt_db
        self._tls = ssl.create_default_context(cafile=ca_file)
        self._tls.minimum_version = ssl.TLSVersion.TLSv1_2
        self._tls.load_cert_chain(tls_cert_file, tls_key_file)
        self._path = "/r1/" + "/".join(quote(part, safe="") for part in service_id.split("/")) + "/rpc"
        with sqlite3.connect(self._db) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS a2a_sdk_exchanges (
                  request_id TEXT PRIMARY KEY, request_jws TEXT NOT NULL, response_jws TEXT,
                  http_status INTEGER, verification TEXT NOT NULL, recorded_at INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS a2a_sdk_received_ids (
                  key_id TEXT NOT NULL, message_id TEXT NOT NULL, PRIMARY KEY (key_id, message_id)
                );
            """)

    def _sign(self, claims: dict) -> str:
        header = _b64(json.dumps({"alg": "EdDSA", "typ": _SIGNATURE_TYPE, "kid": self._key_id},
                                 separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
        payload = _b64(json.dumps(claims, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
        signing_input = f"{header}.{payload}".encode("ascii")
        return f"{header}.{payload}.{_b64(self._private.sign(signing_input))}"

    def _verify(self, compact: str, request: str, status: int) -> tuple[dict, str]:
        parts = compact.split(".")
        if len(parts) != 3:
            raise XRoadVerificationError("unsigned-or-malformed")
        header = _object(_decode(parts[0]))
        if header != {"alg": "EdDSA", "typ": _SIGNATURE_TYPE, "kid": self._server_key_id}:
            raise XRoadVerificationError("untrusted-signing-key")
        payload = _decode(parts[1])
        signature = _decode(parts[2])
        try:
            self._public.verify(signature, f"{parts[0]}.{parts[1]}".encode("ascii"))
        except InvalidSignature as error:
            raise XRoadVerificationError("invalid-signature") from error
        claims = _object(payload)
        now = int(time.time())
        issued, expires = claims.get("iat"), claims.get("exp")
        if (type(issued) is not int or type(expires) is not int or issued > now + 30 or
                expires <= now - 30 or expires <= issued or expires - issued > 300 or not _uuid4(claims.get("jti"))):
            raise XRoadVerificationError("expired-or-invalid-time")
        if (claims.get("iss") != self._service or claims.get("sub") != "procurement-buyer-agent" or
                claims.get("aud") != self._client or claims.get("a2aVersion") != "1.0" or
                type(claims.get("httpStatus")) is not int or claims["httpStatus"] != status or
                claims.get("requestSha256") != hashlib.sha256(request.encode("utf-8")).hexdigest() or
                not isinstance(claims.get("rpc"), dict)):
            raise XRoadVerificationError("response-binding-mismatch")
        return claims["rpc"], claims["jti"]

    def _request(self, method: str, params: dict, request_id: str | None = None) -> dict:
        request_id = request_id or str(uuid.uuid4())
        now = int(time.time())
        rpc = {"jsonrpc": "2.0", "id": request_id, "method": method, "params": params}
        request = self._sign({"iss": self._client, "sub": self._agent, "aud": self._service, "jti": request_id,
                              "iat": now, "exp": now + 300, "a2aVersion": "1.0", "rpc": rpc})
        with sqlite3.connect(self._db) as db:
            db.execute("INSERT INTO a2a_sdk_exchanges VALUES (?, ?, NULL, NULL, 'awaiting-response', ?)",
                       (request_id, request, now))
        connection = http.client.HTTPSConnection(self._host, self._port, timeout=self._timeout, context=self._tls)
        try:
            connection.request("POST", self._path, body=request.encode("utf-8"), headers={
                "Content-Type": "application/jose", "Accept": "application/jose",
                "X-Road-Client": self._client, "A2A-Version": "1.0",
            })
            response = connection.getresponse()
            status, body = response.status, response.read(_MAX_RESPONSE + 1)
        except (OSError, http.client.HTTPException) as error:
            with sqlite3.connect(self._db) as db:
                db.execute("UPDATE a2a_sdk_exchanges SET verification = 'transport-failed' WHERE request_id = ?",
                           (request_id,))
            raise XRoadTransportError("Security Server exchange failed") from error
        finally:
            connection.close()

        try:
            if len(body) > _MAX_RESPONSE:
                raise XRoadVerificationError("response-too-large")
            try:
                compact = body.decode("utf-8")
            except UnicodeDecodeError as error:
                raise XRoadVerificationError("malformed-envelope") from error
            result, response_id = self._verify(compact, request, status)
            rejected_before_rpc = status >= 400 and "error" in result and result.get("id") is None
            if (result.get("jsonrpc") != "2.0" or
                    (result.get("id") != request_id and not rejected_before_rpc) or
                    (status < 400 and ("error" in result or not isinstance(result.get("result"), dict)))):
                raise XRoadVerificationError("response-binding-mismatch")
            with sqlite3.connect(self._db) as db:
                try:
                    db.execute("INSERT INTO a2a_sdk_received_ids VALUES (?, ?)", (self._server_key_id, response_id))
                except sqlite3.IntegrityError as error:
                    raise XRoadVerificationError("replayed-response") from error
                db.execute("""UPDATE a2a_sdk_exchanges SET response_jws = ?, http_status = ?, verification = 'verified'
                              WHERE request_id = ?""", (compact, status, request_id))
        except XRoadVerificationError as error:
            with sqlite3.connect(self._db) as db:
                db.execute("UPDATE a2a_sdk_exchanges SET response_jws = ?, http_status = ?, verification = ? WHERE request_id = ?",
                           (body.decode("utf-8", errors="replace") if len(body) <= _MAX_RESPONSE else None,
                            status, str(error), request_id))
            raise
        if status >= 400 or "error" in result:
            raise XRoadGatewayError(status, result)
        return result["result"]

    def agent_card(self) -> dict:
        return self._request("GetExtendedAgentCard", {})

    def get_task(self, task_id: str) -> dict:
        if not _uuid4(task_id):
            raise ValueError("Invalid task identifier")
        return self._request("GetTask", {"id": task_id})

    def send_message(self, case_id: str, operation: str, arguments: dict) -> dict:
        if not isinstance(case_id, str) or not re.fullmatch(r"[A-Za-z0-9-]{1,80}", case_id):
            raise ValueError("Invalid case identifier")
        if not isinstance(operation, str) or not isinstance(arguments, dict):
            raise ValueError("Invalid operation or arguments")
        message_id = str(uuid.uuid4())
        response = self._request("SendMessage", {"message": {
            "messageId": message_id, "role": "ROLE_USER",
            "parts": [{"data": {"operation": operation, "caseId": case_id, "arguments": arguments},
                       "mediaType": "application/json"}],
        }}, message_id)
        if not isinstance(response.get("task"), dict):
            raise XRoadVerificationError("invalid-task-response")
        return response["task"]

    def ask_question(self, case_id: str, text: str) -> dict:
        return self.send_message(case_id, "clarification.ask", {"text": text})

    def read_clarifications(self, case_id: str) -> dict:
        return self.send_message(case_id, "clarification.list", {})

    def read_negotiation(self, case_id: str) -> dict:
        return self.send_message(case_id, "negotiation.list", {})

    def submit_offer(self, case_id: str, *, action_id: str, offer_version: str, amount_eur: int,
                     evidence_ids: list[str], confidential_content: str) -> dict:
        return self.send_message(case_id, "offer.submit", {
            "actionId": action_id, "offerVersion": offer_version, "amountEur": amount_eur,
            "evidenceIds": evidence_ids, "confidentialContent": confidential_content,
        })
