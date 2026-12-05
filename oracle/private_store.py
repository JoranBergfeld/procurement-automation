"""Private custody store: JSON documents kept as OCI artifacts in an access-controlled registry.

The registry is reached with a short-lived Entra token exchanged for a
repository-scoped registry token. Tokens are never logged or included in errors.
"""

import hashlib
import json
import os
import subprocess
import urllib.error
import urllib.parse
import urllib.request

from . import CustodyUnavailable

MANIFEST = "application/vnd.oci.image.manifest.v1+json"
ARTIFACT = "application/vnd.procurement.heldout.v1+json"
EMPTY = b"{}"


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def azure_cli_token():
    """Entra token for the signed-in Azure CLI identity (the workflow's federated assurance identity)."""
    subscription = os.environ.get("AZURE_SUBSCRIPTION_ID", "")
    scope = f" --subscription {subscription}" if subscription.replace("-", "").isalnum() else ""
    for resource in ("https://containerregistry.azure.net", "https://management.azure.com"):
        result = subprocess.run(
            f"az account get-access-token --resource {resource}{scope} --query accessToken -o tsv",
            shell=True, capture_output=True, text=True)
        if result.returncode == 0 and result.stdout.strip():
            yield result.stdout.strip()


class RegistryStore:
    def __init__(self, registry, token_provider, *, scheme="https"):
        self._registry, self._token_provider, self._base = registry, token_provider, f"{scheme}://{registry}"
        self._opener = urllib.request.build_opener(_NoRedirect)

    def _request(self, method, url, *, data=None, headers=None, token=None):
        if url.startswith("/"):
            url = self._base + url
        headers = dict(headers or {})
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with self._opener.open(request, timeout=60) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as error:
            if error.code in (301, 302, 303, 307, 308) and error.headers.get("Location"):
                # Blob redirects point at storage with their own signature: follow without registry credentials.
                return self._request("GET", urllib.parse.urljoin(url, error.headers["Location"]))
            raise CustodyUnavailable(f"registry returned HTTP {error.code} for {method} {urllib.parse.urlparse(url).path}") from None
        except (urllib.error.URLError, OSError, ValueError):
            raise CustodyUnavailable("registry is unreachable") from None

    def _form(self, path, fields):
        _, _, body = self._request("POST", path, data=urllib.parse.urlencode(fields).encode(),
                                   headers={"Content-Type": "application/x-www-form-urlencoded"})
        return json.loads(body)

    def _access(self, repository, actions):
        tokens = self._token_provider()
        failure = CustodyUnavailable("no identity token is available")
        for entra in ([tokens] if isinstance(tokens, str) else tokens):
            try:
                refresh = self._form("/oauth2/exchange", {"grant_type": "access_token", "service": self._registry,
                                                          "access_token": entra})["refresh_token"]
                return self._form("/oauth2/token", {"grant_type": "refresh_token", "service": self._registry,
                                                    "scope": f"repository:{repository}:{actions}",
                                                    "refresh_token": refresh})["access_token"]
            except CustodyUnavailable as error:
                failure = error
            except (KeyError, ValueError):
                failure = CustodyUnavailable("registry token exchange returned an unexpected response")
        raise failure

    def fetch_json(self, repository, tag):
        token = self._access(repository, "pull")
        try:
            _, _, body = self._request("GET", f"/v2/{repository}/manifests/{tag}", headers={"Accept": MANIFEST}, token=token)
            digest = json.loads(body)["layers"][0]["digest"]
            _, _, data = self._request("GET", f"/v2/{repository}/blobs/{digest}", token=token)
            if "sha256:" + hashlib.sha256(data).hexdigest() != digest:
                raise CustodyUnavailable("stored content does not match its digest")
            return json.loads(data.decode("utf-8"))
        except (KeyError, IndexError, ValueError, UnicodeDecodeError):
            raise CustodyUnavailable("stored artifact is not a readable document") from None

    def _upload(self, repository, token, data):
        digest = "sha256:" + hashlib.sha256(data).hexdigest()
        _, headers, _ = self._request("POST", f"/v2/{repository}/blobs/uploads/", data=b"", token=token)
        location = urllib.parse.urljoin(self._base, headers.get("Location", ""))
        separator = "&" if "?" in location else "?"
        self._request("PUT", f"{location}{separator}digest={urllib.parse.quote(digest, safe='')}", data=data,
                      headers={"Content-Type": "application/octet-stream"}, token=token)
        return {"digest": digest, "size": len(data)}

    def store_json(self, repository, tag, document):
        token = self._access(repository, "pull,push")
        data = json.dumps(document, sort_keys=True, ensure_ascii=False).encode("utf-8")
        manifest = {
            "schemaVersion": 2, "mediaType": MANIFEST, "artifactType": ARTIFACT,
            "config": {"mediaType": "application/vnd.oci.empty.v1+json", **self._upload(repository, token, EMPTY)},
            "layers": [{"mediaType": ARTIFACT, **self._upload(repository, token, data)}],
        }
        self._request("PUT", f"/v2/{repository}/manifests/{tag}", data=json.dumps(manifest).encode(),
                      headers={"Content-Type": MANIFEST}, token=token)
        return manifest["layers"][0]["digest"]
