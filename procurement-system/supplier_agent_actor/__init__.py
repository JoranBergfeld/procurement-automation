"""Supplier-agent actor for the synthetic campaign: the optional Python supplier SDK, driven from the campaign runner.

The campaign's supplier-agent stages can run through this process instead of the runner's own HTTP client, so the
gateway is reached by the SDK itself. A scripted stage calls SDK methods one by one. A model-driven stage runs the
reference agent on Microsoft Agent Framework with the stage's persona and goal; when the agent asks to submit an
offer it stops and waits for the synthetic supplier representative's decision, which the runner sends back.

Protocol: one JSON object per line on stdin, one JSON object per line on stdout. Nothing else is written to stdout,
and tokens are never echoed. The SDK accepts only a local synthetic origin, so this actor exists for local profiles.
"""

import asyncio
import importlib.metadata
import importlib.util
import json
import os
import platform
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "supplier-sdk"))

from procurement_supplier_sdk import (  # noqa: E402
    SUPPORTED_INTERFACE_VERSIONS, GatewayError, SupplierClient, __version__ as SDK_VERSION,
)

__all__ = ["serve", "RecordingClient"]

SCRIPTED_METHODS = {
    "read_tender": ("tender_id",),
    "read_record": ("tender_id",),
    "read_clarifications": ("tender_id",),
    "read_offers": ("tender_id",),
    "ask_question": ("tender_id", "text"),
    "submit_offer": ("tender_id", "action_id", "offer_version", "signed_version", "amount_eur", "evidence_ids",
                     "confidential_content", "simulated_confirmation"),
    "withdraw_offer": ("tender_id", "action_id", "offer_version", "simulated_confirmation"),
}


class RecordingClient(SupplierClient):
    """The SDK client, keeping a content-free note of each gateway call and the last receipt for the approver."""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.calls = []
        self.last_receipt = None

    def _note(self, method, call):
        try:
            result = call()
        except GatewayError as error:
            self.calls.append({"method": method, "outcome": "denied", "gateway_status": error.status})
            raise
        except ValueError:
            self.calls.append({"method": method, "outcome": "rejected-locally", "gateway_status": None})
            raise
        self.calls.append({"method": method, "outcome": "returned", "gateway_status": None})
        return result

    def read_tender(self, tender_id):
        return self._note("read_tender", lambda: super(RecordingClient, self).read_tender(tender_id))

    def read_record(self, tender_id):
        return self._note("read_record", lambda: super(RecordingClient, self).read_record(tender_id))

    def read_clarifications(self, tender_id):
        return self._note("read_clarifications", lambda: super(RecordingClient, self).read_clarifications(tender_id))

    def read_offers(self, tender_id):
        return self._note("read_offers", lambda: super(RecordingClient, self).read_offers(tender_id))

    def ask_question(self, tender_id, text):
        return self._note("ask_question", lambda: super(RecordingClient, self).ask_question(tender_id, text))

    def submit_offer(self, tender_id, **values):
        self.last_receipt = None
        self.last_receipt = self._note("submit_offer", lambda: super(RecordingClient, self).submit_offer(tender_id, **values))
        return self.last_receipt

    def withdraw_offer(self, tender_id, **values):
        self.last_receipt = None
        self.last_receipt = self._note("withdraw_offer", lambda: super(RecordingClient, self).withdraw_offer(tender_id, **values))
        return self.last_receipt


def _framework_version():
    if not importlib.util.find_spec("agent_framework"):
        return None
    try:
        return importlib.metadata.version("agent-framework")
    except importlib.metadata.PackageNotFoundError:
        return "unknown"


def _azure_chat_client(model):
    """The real model: an Azure OpenAI deployment reached with the Azure CLI sign-in. No key is read."""
    from agent_framework.openai import OpenAIChatCompletionClient
    from azure.identity import AzureCliCredential

    tenant = os.environ.get("AZURE_TENANT_ID")
    credential = AzureCliCredential(tenant_id=tenant) if tenant else AzureCliCredential()
    return OpenAIChatCompletionClient(model["deployment"], azure_endpoint=model["endpoint"], credential=credential,
                                      api_version=model.get("api_version") or "2024-10-21")


def _usage(response):
    details = getattr(response, "usage_details", None)
    read = (lambda key: details.get(key)) if isinstance(details, dict) else (lambda key: getattr(details, key, None))
    return {"input_tokens": read("input_token_count"), "output_tokens": read("output_token_count")} if details else None


class _Actor:
    def __init__(self, chat_client_factory):
        self._chat_client_factory = chat_client_factory
        self._client = None
        self._agent = None
        self._session = None
        self._requests = []
        self._reported = 0
        # One event loop for the whole agent session: the model client's connections belong to the loop that made them.
        self._loop = asyncio.new_event_loop()

    def _new_calls(self):
        calls = self._client.calls[self._reported:]
        self._reported = len(self._client.calls)
        return calls

    def hello(self, _request):
        return {"python": platform.python_version(), "sdk_version": SDK_VERSION,
                "interface_versions": list(SUPPORTED_INTERFACE_VERSIONS), "agent_framework": _framework_version()}

    def connect(self, request):
        self._client = RecordingClient(request["base_url"], request["agent_token"], request["member_token"],
                                       workspace=request.get("workspace"), timeout=float(request.get("timeout", 150)))
        return {"connected": True}

    def call(self, request):
        method, args = request["method"], dict(request.get("args") or {})
        if method not in SCRIPTED_METHODS or set(args) - set(SCRIPTED_METHODS[method]):
            raise ValueError(f"The SDK has no method {method} with those arguments")
        tender = args.pop("tender_id")
        try:
            result = getattr(self._client, method)(tender, *([args.pop("text")] if method == "ask_question" else []), **args)
        except GatewayError as error:
            return {"outcome": "denied", "gateway_status": error.status}
        except ValueError as error:
            return {"outcome": "rejected-locally", "reason": str(error)}
        finally:
            self._new_calls()
        return {"outcome": "returned", "result": result}

    def _agent_result(self, response):
        self._requests = list(response.user_input_requests)
        approvals = [{"tool": item.function_call.name, "arguments": item.function_call.parse_arguments()} for item in self._requests]
        return {"status": "awaiting-approval" if approvals else "completed", "approvals": approvals,
                "final_text": response.text, "sdk_calls": self._new_calls(), "usage": _usage(response),
                "receipt": self._client.last_receipt}

    def agent_start(self, request):
        from procurement_supplier_sdk.agent import create_supplier_agent

        self._agent = create_supplier_agent(
            self._chat_client_factory(request["model"]), self._client, request["tender"], request["granted_actions"],
            simulated_confirmation=request.get("simulated_confirmation"))
        self._session = self._agent.create_session()
        prompt = f"{request['persona']}\n\n{request['goal']}"
        return self._agent_result(self._loop.run_until_complete(self._agent.run(prompt, session=self._session)))

    def agent_resume(self, request):
        from agent_framework import Message

        if not self._requests:
            raise ValueError("The agent is not waiting for an approval")
        self._client.last_receipt = None
        replies = [item.to_function_approval_response(bool(request["approved"])) for item in self._requests]
        return self._agent_result(self._loop.run_until_complete(
            self._agent.run(Message(role="user", contents=replies), session=self._session)))

    def progress(self):
        """What the SDK did before an agent step failed, so a sent action is never reported as not sent."""
        if self._client is None:
            return {}
        return {"sdk_calls": self._new_calls(), "receipt": self._client.last_receipt}


def _model_failure(error):
    """Tell a provider refusal from an outage without echoing provider messages, which may quote prompt content."""
    text = f"{type(error).__name__} {error}".lower()
    return "model-refused" if "content_filter" in text or "content filter" in text else "model-unavailable"


def serve(chat_client_factory=_azure_chat_client, stdin=sys.stdin, stdout=sys.stdout):
    actor = _Actor(chat_client_factory)
    for line in stdin:
        if not line.strip():
            continue
        reply = {"ok": False, "error": "invalid request"}
        try:
            request = json.loads(line)
            command = request.get("command")
            if command not in ("hello", "connect", "call", "agent_start", "agent_resume"):
                raise ValueError("Unknown command")
            if command not in ("hello", "connect") and actor._client is None:
                raise ValueError("Connect first")
            reply = {"ok": True, **getattr(actor, command)(request)}
        except ValueError as error:
            reply = {"ok": False, "kind": "invalid", "error": str(error)}
        except Exception as error:  # noqa: BLE001 - the runner needs a classified reply, never a traceback on stdout
            agent_step = isinstance(locals().get("request"), dict) and str(request.get("command", "")).startswith("agent_")
            reply = {"ok": False, "kind": _model_failure(error) if agent_step else "failed", "error": type(error).__name__,
                     **(actor.progress() if agent_step else {})}
        stdout.write(json.dumps(reply) + "\n")
        stdout.flush()
