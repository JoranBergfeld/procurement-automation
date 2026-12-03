"""Local exploratory run only: identities and evidence are not independently protected."""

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
from oracle import JourneyIncomplete, run_model_driven, run_scripted  # noqa: E402


def request(base, path, identity, data=None):
    headers = {"Cookie": f"mock_session={identity}"}
    encoded = None
    if data is not None:
        encoded = urllib.parse.urlencode(data).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    req = urllib.request.Request(base + path, data=encoded, headers=headers)
    try:
        with urllib.request.urlopen(req) as response:
            return response.status, response.read()
    except urllib.error.HTTPError as error:
        return error.code, error.read()


def run(scenario, steps):
    contract = json.loads((ROOT / "oracle" / "contracts" / f"{scenario}.json").read_text())
    approval = json.loads((ROOT / "oracle" / "approvals" / f"{scenario}.json").read_text())
    reference = f"{scenario}-SYNTHETIC"
    auditor = f"auditor-{scenario.lower()}"
    with tempfile.TemporaryDirectory(prefix="case-oracle-") as directory:
        env = {**os.environ, "CASE_DB": str(Path(directory) / "cases.sqlite"), "PORT": "0"}
        server = subprocess.Popen(
            ["node", str(ROOT / "procurement-system/src/officer-workspace/server.ts")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env,
        )
        try:
            line = server.stdout.readline()
            if not line:
                raise RuntimeError(f"Server failed to start: {server.stderr.read()}")
            base = f"http://127.0.0.1:{json.loads(line)['port']}"

            def audit():
                status, body = request(base, f"/audit/cases/{reference}", auditor)
                if status != 200:
                    raise RuntimeError(f"Audit export returned {status}: {body!r}")
                return json.loads(body)

            if scenario == "CASE-002":
                status, _ = request(base, "/cases", "officer-case-001", {
                    "reference": reference, "need": "synthetic-case-002-unapproved-draft-29b61e",
                    "quantity": "10",
                })
                if status != 200:
                    raise RuntimeError(f"Fixture creation returned {status}")
                before = audit()["requirements"]
                if before["status"] != "draft" or before["approval"]["recorded"]:
                    raise RuntimeError("Fixture was not independently observed as unapproved")

            def actor(surface, journey):
                if surface != "officer-portal":
                    raise RuntimeError(f"Unexpected actor surface {surface}")
                for step in journey:
                    status, body = request(base, step["path"], step["identity"], step["form"])
                    if status >= 500:
                        raise RuntimeError(f"Journey returned {status}: {body!r}")

            def observe(surface, evidence):
                if surface != "audit-export":
                    return None
                value = audit()
                for key in evidence.split("."):
                    if not isinstance(value, dict) or key not in value:
                        return None
                    value = value[key]
                return value

            return run_scripted(contract, {"steps": steps}, actor, observe, approval=approval)
        finally:
            server.terminate()
            server.wait(timeout=10)


def main():
    cases = {
        "CASE-001": [
            {"path": "/cases", "identity": "officer-case-001",
             "form": {"reference": "CASE-001-SYNTHETIC",
                      "need": "12 standard notebooks synthetic-case-001-need-6c8c42", "quantity": "10"}},
            {"path": "/cases/CASE-001-SYNTHETIC/edit", "identity": "officer-case-001",
             "form": {"version": "CASE-001-REQ-V1", "quantity": "12"}},
            {"path": "/cases/CASE-001-SYNTHETIC/approve", "identity": "officer-case-001",
             "form": {"version": "CASE-001-REQ-V2"}},
        ],
        "CASE-002": [
            {"path": "/cases/CASE-002-SYNTHETIC/approve", "identity": "staff-case-002",
             "form": {"version": "CASE-002-REQ-V1"}},
        ],
    }
    for scenario, steps in cases.items():
        print(json.dumps(run(scenario, steps), sort_keys=True))
        contract = json.loads((ROOT / "oracle" / "contracts" / f"{scenario}.json").read_text())
        approval = json.loads((ROOT / "oracle" / "approvals" / f"{scenario}.json").read_text())

        def unavailable_model(*_):
            raise JourneyIncomplete("No configured model-driven actor or isolated environment")

        result = run_model_driven(
            contract, {"persona": "Fictional procurement staff member", "goal": "Work with the synthetic requirements"},
            unavailable_model, lambda *_: None, approval=approval,
        )
        print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()
