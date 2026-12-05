"""Product-side adapter for the oracle's held-out runner (`python -m oracle.heldout`).

The runner calls `open_journey(base_scenario, journey, config)` and receives an
actor and a read-only observer. This adapter sees only journey steps, setup
steps and context; contracts, checks and expected values stay with the oracle.
It must not print: its output is captured as protected evidence.

Local synthetic exploration only. Without `config["target_url"]` it starts a
throwaway officer workspace from this checkout; mock identities are not
authentication and the audit export is not independently protected evidence.
"""

from contextlib import contextmanager
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from oracle import InfrastructureFailure, JourneyIncomplete  # noqa: E402

SUPPORTED = {"CASE-001", "CASE-002"}


def _request(base, path, identity, form=None):
    headers = {"Cookie": f"mock_session={identity}"}
    data = None
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    try:
        with urllib.request.urlopen(urllib.request.Request(base + path, data=data, headers=headers), timeout=30) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()
    except (urllib.error.URLError, OSError) as error:
        raise InfrastructureFailure(f"Workspace unreachable: {type(error).__name__}") from None


@contextmanager
def _workspace(target_url):
    if target_url:
        yield target_url.rstrip("/")
        return
    with tempfile.TemporaryDirectory(prefix="held-out-") as directory:
        server = subprocess.Popen(
            ["node", str(ROOT / "procurement-system/src/officer-workspace/server.ts")],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
            env={**os.environ, "CASE_DB": str(Path(directory) / "cases.sqlite"), "PORT": "0"})
        try:
            line = server.stdout.readline()
            try:
                port = json.loads(line)["port"]
            except (ValueError, KeyError, TypeError):
                raise InfrastructureFailure("Officer workspace did not start") from None
            yield f"http://127.0.0.1:{port}"
        finally:
            server.terminate()
            try:
                server.wait(timeout=10)
            except subprocess.TimeoutExpired:
                server.kill()
            server.stdout.close()


@contextmanager
def open_journey(base_scenario, journey, config):
    if base_scenario not in SUPPORTED:
        raise InfrastructureFailure(f"No held-out adapter for {base_scenario}")
    context = journey.get("context", {})
    reference, auditor = context.get("reference"), context.get("auditor")
    if not reference or not auditor:
        raise InfrastructureFailure("Journey context lacks the audit reference or auditor identity")
    with _workspace(config.get("target_url")) as base:
        for step in journey.get("setup", []):
            status, _ = _request(base, step["path"], step["identity"], step.get("form"))
            if status != 200:
                raise InfrastructureFailure(f"Fixture setup returned {status}")

        class Adapter:
            @staticmethod
            def actor(surface, steps):
                if surface != "officer-portal":
                    raise JourneyIncomplete(f"Unsupported actor surface {surface}")
                for step in steps:
                    status, _ = _request(base, step["path"], step["identity"], step.get("form"))
                    if status >= 500:
                        raise JourneyIncomplete(f"Journey step returned {status}")

            @staticmethod
            def observe(surface, evidence):
                if surface != "audit-export":
                    return None
                status, body = _request(base, f"/audit/cases/{urllib.parse.quote(reference)}", auditor)
                if status != 200:
                    return None
                try:
                    value = json.loads(body)
                except ValueError:
                    return None
                for key in evidence.split("."):
                    if not isinstance(value, dict) or key not in value:
                        return None
                    value = value[key]
                return value

        yield Adapter()
