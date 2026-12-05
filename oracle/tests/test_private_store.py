"""Private custody store round trip against a local fake registry speaking the OCI distribution API."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import hashlib
import json
import threading
import unittest
from urllib.parse import parse_qs, urlparse

from oracle.heldout import CustodyUnavailable
from oracle.private_store import RegistryStore


class FakeRegistry(BaseHTTPRequestHandler):
    blobs, manifests, uploads, scopes = {}, {}, {}, []

    def log_message(self, *_):
        pass

    def _send(self, status, body=b"", headers=None):
        self.send_response(status)
        for key, value in (headers or {}).items():
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _body(self):
        return self.rfile.read(int(self.headers.get("Content-Length", 0)))

    def _authorised(self):
        if self.headers.get("Authorization") == "Bearer registry-access":
            return True
        self._send(401)
        return False

    def do_POST(self):
        path = urlparse(self.path).path
        form = parse_qs(self._body().decode()) if path.startswith("/oauth2/") else {}
        if path == "/oauth2/exchange":
            ok = form.get("access_token") == ["entra-token"]
            return self._send(200 if ok else 401, json.dumps({"refresh_token": "refresh"}).encode() if ok else b"")
        if path == "/oauth2/token":
            self.scopes.append(form.get("scope", [""])[0])
            ok = form.get("refresh_token") == ["refresh"]
            return self._send(200 if ok else 401, json.dumps({"access_token": "registry-access"}).encode() if ok else b"")
        if path.endswith("/blobs/uploads/") and self._authorised():
            return self._send(202, headers={"Location": f"{path}session-1?state=x"})
        self._send(404)

    def do_PUT(self):
        if not self._authorised():
            return
        url = urlparse(self.path)
        data = self._body()
        if "/blobs/uploads/" in url.path:
            digest = parse_qs(url.query)["digest"][0]
            if digest != "sha256:" + hashlib.sha256(data).hexdigest():
                return self._send(400)
            self.blobs[digest] = data
            return self._send(201)
        if "/manifests/" in url.path:
            self.manifests[url.path] = data
            return self._send(201)
        self._send(404)

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith("/redirected/"):
            # Like a storage redirect target: must be fetched without registry credentials.
            if self.headers.get("Authorization"):
                return self._send(400)
            return self._send(200, self.blobs.get(path.split("/")[-1], b""))
        if not self._authorised():
            return
        if "/manifests/" in path:
            return self._send(200, self.manifests[path]) if path in self.manifests else self._send(404)
        if "/blobs/" in path:
            digest = path.split("/")[-1]
            return self._send(307, headers={"Location": f"/redirected/{digest}"}) if digest in self.blobs else self._send(404)
        self._send(404)


class PrivateStoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), FakeRegistry)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.registry = f"127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def store(self, token="entra-token"):
        return RegistryStore(self.registry, lambda: token, scheme="http")

    def test_stored_document_is_fetched_back_intact_with_repository_scoped_tokens(self):
        document = {"set_id": "synthetic", "cases": [{"note": "õäö synthetic"}]}
        self.store().store_json("held-out/cases", "v1", document)
        self.assertEqual(self.store().fetch_json("held-out/cases", "v1"), document)
        self.assertEqual(set(FakeRegistry.scopes), {"repository:held-out/cases:pull,push", "repository:held-out/cases:pull"})

    def test_rejected_identity_missing_artifact_and_unreachable_registry_are_custody_unavailable(self):
        with self.assertRaises(CustodyUnavailable):
            self.store(token="wrong").fetch_json("held-out/cases", "v1")
        with self.assertRaises(CustodyUnavailable):
            self.store().fetch_json("held-out/cases", "absent")
        with self.assertRaises(CustodyUnavailable):
            RegistryStore("127.0.0.1:1", lambda: "entra-token", scheme="http").fetch_json("held-out/cases", "v1")

    def test_tampered_content_is_rejected(self):
        self.store().store_json("held-out/cases", "v2", {"a": 1})
        digest = json.loads(FakeRegistry.manifests["/v2/held-out/cases/manifests/v2"])["layers"][0]["digest"]
        FakeRegistry.blobs[digest] = b'{"a": 2}'
        with self.assertRaises(CustodyUnavailable):
            self.store().fetch_json("held-out/cases", "v2")

    def test_failure_messages_never_contain_the_token(self):
        try:
            self.store(token="secret-entra-token").fetch_json("held-out/cases", "v1")
        except CustodyUnavailable as error:
            self.assertNotIn("secret-entra-token", str(error))


if __name__ == "__main__":
    unittest.main()
