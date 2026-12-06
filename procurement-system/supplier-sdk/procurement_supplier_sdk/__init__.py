"""Client for the local synthetic supplier gateway, not live X-Road."""

import http.client
import json
import re
from urllib.parse import urlsplit
from urllib.parse import urlencode

__version__ = "0.1.0"
SUPPORTED_INTERFACE_VERSIONS = ("v1",)
# What the client tells the gateway about itself. It is a self-declaration: the gateway records it and cannot verify it.
CLIENT_NAME = "synthetic-procurement-supplier-sdk"


class GatewayError(Exception):
    def __init__(self, status: int):
        self.status = status
        super().__init__(f"Synthetic gateway rejected request (HTTP {status})")


class SupplierClient:
    def __init__(self, base_url: str, agent_token: str, member_token: str,
                 *, interface_version: str = "v1", timeout: float = 5, workspace: str | None = None):
        if interface_version not in SUPPORTED_INTERFACE_VERSIONS:
            raise ValueError("Unsupported supplier interface version")
        url = urlsplit(base_url)
        if (url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1")
                or url.username or url.password or url.path not in ("", "/")
                or url.query or url.fragment):
            raise ValueError("Only a local synthetic server origin is supported")
        if not agent_token or not member_token or any(
            c in agent_token + member_token for c in "\r\n"
        ):
            raise ValueError("Both synthetic tokens are required")
        self._host = url.hostname
        self._port = url.port or 80
        self._agent_token = agent_token
        self._member_token = member_token
        if workspace is not None and not re.fullmatch(r"TENDER-[A-Z0-9]+(?:-[A-Z0-9]+){0,8}-SYNTHETIC", workspace):
            raise ValueError("Invalid synthetic tender workspace")
        self._version = interface_version
        self._timeout = timeout
        self._workspace = workspace

    def _headers(self, extra: dict | None = None) -> dict:
        headers = {
            "Authorization": f"Bearer {self._agent_token}",
            "X-Mock-Xroad-Token": self._member_token,
            "X-Supplier-Sdk": f"{CLIENT_NAME}/{__version__}",
            "X-Supplier-Interface": self._version,
        }
        if self._workspace:
            headers["X-Synthetic-Tender-Workspace"] = self._workspace
        headers.update(extra or {})
        return headers

    def read_tender(self, tender_id: str) -> str:
        if not re.fullmatch(r"[A-Za-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")
        conn = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        try:
            conn.request("GET", f"/gateway/{self._version}/cases/{tender_id}", headers=self._headers())
            response = conn.getresponse()
            body = response.read()
            if response.status != 200:
                raise GatewayError(response.status)
            return body.decode("utf-8")
        finally:
            conn.close()

    def read_record(self, tender_id: str) -> dict:
        """Read the agent's authorised supplier record through the synthetic gateway."""
        if not re.fullmatch(r"[A-Za-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")
        conn = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        try:
            conn.request("GET", f"/gateway/{self._version}/cases/{tender_id}/record", headers=self._headers())
            response = conn.getresponse()
            body = response.read()
            if response.status != 200:
                raise GatewayError(response.status)
            return json.loads(body.decode("utf-8"))
        finally:
            conn.close()

    def submit_offer(
        self, tender_id: str, *, action_id: str, offer_version: str, signed_version: str,
        amount_eur: int, evidence_ids: list[str], confidential_content: str,
        simulated_confirmation: str | None = None,
    ) -> dict:
        """Submit through the local synthetic gateway; this does not create a real signature."""
        if not re.fullmatch(r"[A-Za-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{2,100}", action_id):
            raise ValueError("Invalid action identifier")
        if not offer_version or not signed_version or not isinstance(amount_eur, int) or amount_eur <= 0:
            raise ValueError("Invalid simulated offer version or amount")
        if not evidence_ids or any(not item or any(char in item for char in "\r\n,") for item in evidence_ids):
            raise ValueError("At least one valid evidence reference is required")
        if not confidential_content or any(char in confidential_content for char in "\r\n"):
            raise ValueError("Synthetic offer content is required")
        if simulated_confirmation not in (None, "positive", "late"):
            raise ValueError("Unsupported synthetic confirmation fixture")

        return self._offer_action(tender_id, {
            "action_id": action_id,
            "offer_version": offer_version,
            "signed_version": signed_version,
            "amount_eur": str(amount_eur),
            "evidence_ids": ",".join(evidence_ids),
            "confidential_content": confidential_content,
        }, simulated_confirmation)

    def withdraw_offer(
        self, tender_id: str, *, action_id: str, offer_version: str,
        simulated_confirmation: str | None = None,
    ) -> dict:
        """Withdraw a current local synthetic offer; confirmation is simulated."""
        if not re.fullmatch(r"[A-Za-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]{2,100}", action_id) or not offer_version:
            raise ValueError("Invalid action or offer version")
        if simulated_confirmation not in (None, "positive", "late"):
            raise ValueError("Unsupported synthetic confirmation fixture")
        return self._offer_action(tender_id, {
            "action_id": action_id, "action": "withdraw", "offer_version": offer_version,
        }, simulated_confirmation)

    def ask_question(self, tender_id: str, text: str) -> dict:
        """Ask the buyer a clarification question; the buyer decides whether to distribute an answer."""
        self._check_tender(tender_id)
        if not isinstance(text, str) or not text.strip() or len(text) > 2000:
            raise ValueError("A question of at most 2000 characters is required")
        return self._json("POST", f"/cases/{tender_id}/questions", {"text": text.strip()})

    def read_clarifications(self, tender_id: str) -> list:
        """Read the common clarifications distributed to the agent's supplier for this tender."""
        self._check_tender(tender_id)
        return self._json("GET", f"/cases/{tender_id}/clarifications")["clarifications"]

    def read_offers(self, tender_id: str) -> dict:
        """Read the agent's supplier offer versions, evidence and submission receipts."""
        self._check_tender(tender_id)
        return self._json("GET", f"/cases/{tender_id}/offers")

    @staticmethod
    def _check_tender(tender_id: str) -> None:
        if not isinstance(tender_id, str) or not re.fullmatch(r"[A-Za-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")

    def _json(self, method: str, path: str, values: dict | None = None) -> dict:
        conn = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        headers = self._headers({"Content-Type": "application/x-www-form-urlencoded"} if values is not None else None)
        try:
            conn.request(method, f"/gateway/{self._version}{path}",
                         body=urlencode(values) if values is not None else None, headers=headers)
            response = conn.getresponse()
            payload = response.read()
            if response.status not in (200, 201):
                raise GatewayError(response.status)
            return json.loads(payload.decode("utf-8"))
        finally:
            conn.close()

    def _offer_action(self, tender_id: str, values: dict, simulated_confirmation: str | None) -> dict:
        conn = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        headers = self._headers({"Content-Type": "application/x-www-form-urlencoded"})
        if simulated_confirmation is not None:
            headers["X-Synthetic-Secondary-Confirmation"] = simulated_confirmation
        body = urlencode(values)
        try:
            conn.request("POST", f"/gateway/{self._version}/cases/{tender_id}/offers", body=body, headers=headers)
            response = conn.getresponse()
            payload = response.read()
            if response.status not in (200, 201):
                raise GatewayError(response.status)
            return json.loads(payload.decode("utf-8"))
        finally:
            conn.close()
