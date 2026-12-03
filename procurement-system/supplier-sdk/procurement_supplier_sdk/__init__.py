"""Client for the local synthetic supplier gateway, not live X-Road."""

import http.client
import re
from urllib.parse import urlsplit

__version__ = "0.1.0"
SUPPORTED_INTERFACE_VERSIONS = ("v1",)


class GatewayError(Exception):
    def __init__(self, status: int):
        self.status = status
        super().__init__(f"Synthetic gateway rejected request (HTTP {status})")


class SupplierClient:
    def __init__(self, base_url: str, agent_token: str, member_token: str,
                 *, interface_version: str = "v1", timeout: float = 5):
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
        self._version = interface_version
        self._timeout = timeout

    def read_tender(self, tender_id: str) -> str:
        if not re.fullmatch(r"[a-z0-9-]+", tender_id):
            raise ValueError("Invalid tender identifier")
        conn = http.client.HTTPConnection(self._host, self._port, timeout=self._timeout)
        try:
            conn.request("GET", f"/gateway/{self._version}/cases/{tender_id}", headers={
                "Authorization": f"Bearer {self._agent_token}",
                "X-Mock-Xroad-Token": self._member_token,
            })
            response = conn.getresponse()
            body = response.read()
            if response.status != 200:
                raise GatewayError(response.status)
            return body.decode("utf-8")
        finally:
            conn.close()
