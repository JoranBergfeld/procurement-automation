"""Freshly provisioned local product environments and per-identity portal sessions."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import urllib.error
import urllib.parse
import urllib.request

from oracle import InfrastructureFailure

PRODUCT_ROOT = Path(__file__).resolve().parents[1]
REPOSITORY_ROOT = PRODUCT_ROOT.parent


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_args, **_kwargs):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


class PortalSession:
    """One mock identity's session; separate sessions never share cookies."""

    def __init__(self, base, identity, *, headers=None, timeout=10):
        self.base = base
        self.identity = identity
        self.timeout = timeout
        self.headers = dict(headers or {})
        status, response_headers, _ = self._send("GET", "/login?" + urllib.parse.urlencode({"identity": identity}))
        cookie = response_headers.get("set-cookie", "").split(";")[0]
        if status != 303 or not cookie:
            raise InfrastructureFailure(f"Mock login for {identity} returned {status}")
        self.headers["Cookie"] = cookie

    def _send(self, method, path, form=None):
        data = urllib.parse.urlencode(form).encode() if form is not None else None
        headers = dict(self.headers)
        if data is not None:
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        request = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with _OPENER.open(request, timeout=self.timeout) as response:
                return response.status, {k.lower(): v for k, v in response.getheaders()}, response.read().decode()
        except urllib.error.HTTPError as error:
            return error.code, {k.lower(): v for k, v in error.headers.items()}, error.read().decode()
        except (urllib.error.URLError, OSError) as error:
            raise InfrastructureFailure(f"{method} {path} failed: {error}") from error

    def get(self, path):
        status, _, body = self._send("GET", path)
        return status, body

    def post(self, path, form):
        status, _, body = self._send("POST", path, form)
        return status, body


def application_version():
    """Commit of the checkout under test, marked dirty when product files differ."""
    try:
        commit = subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPOSITORY_ROOT, capture_output=True,
                                text=True, check=True).stdout.strip()
        dirty = subprocess.run(["git", "status", "--porcelain", "--", "procurement-system"], cwd=REPOSITORY_ROOT,
                               capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return None
    return f"{commit}-dirty" if dirty else commit


class LocalEnvironment:
    """A loopback-only product server with its own SQLite file, created per journey."""

    profile = "local-loopback-ephemeral-sqlite"

    def __init__(self):
        self.base = None
        self.record = {"profile": self.profile, "provisioned": False, "cleanup": "not-attempted"}

    def __enter__(self):
        self.directory = tempfile.mkdtemp(prefix="matched-journey-")
        env = {**os.environ, "PORT": "0", "CASE_DB": str(Path(self.directory) / "cases.sqlite")}
        env.pop("NODE_ENV", None)
        try:
            self.process = subprocess.Popen(
                ["node", "src/officer-workspace/server.ts"], cwd=PRODUCT_ROOT, env=env,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
        except OSError as error:
            self._cleanup()
            raise InfrastructureFailure(f"Product server could not start: {error}") from error
        line = self.process.stdout.readline()
        if not line:
            self.__exit__(None, None, None)
            raise InfrastructureFailure("Product server did not report a listening port")
        port = json.loads(line)["port"]
        self.base = f"http://127.0.0.1:{port}"
        version = subprocess.run(["node", "--version"], capture_output=True, text=True).stdout.strip()
        self.record.update(provisioned=True, base_url=self.base, node_version=version)
        return self

    def session(self, identity, **kwargs):
        return PortalSession(self.base, identity, **kwargs)

    def _cleanup(self):
        errors = []
        process = getattr(self, "process", None)
        if process is not None:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                errors.append("server required kill")
            for stream in (process.stdout, process.stderr):
                if stream:
                    stream.close()
        try:
            shutil.rmtree(self.directory)
        except OSError as error:
            errors.append(f"temporary data not removed: {error}")
        self.record["cleanup"] = "completed" if not errors else "failed: " + "; ".join(errors)

    def __exit__(self, *_):
        self._cleanup()
        return False


def sha256(text):
    return hashlib.sha256(text.encode()).hexdigest()
