"""Opt-in live run of the reference supplier agent against an Azure OpenAI deployment (Entra only).

Skipped unless SUPPLIER_AGENT_LIVE=1, SUPPLIER_AGENT_ENDPOINT and SUPPLIER_AGENT_DEPLOYMENT are set.
Authentication uses AzureCliCredential; no API key or token is read or printed. The human approval
for the proposed submission is always rejected, so the run must end with no submission recorded.
Set SUPPLIER_AGENT_LIVE_EVIDENCE to a file path to write a sanitized evidence record.
"""
import asyncio
import json
import os
import unittest

from tests.supplier_agent.test_reference_agent import LocalServer

LIVE = os.environ.get("SUPPLIER_AGENT_LIVE") == "1"


@unittest.skipUnless(LIVE and os.environ.get("SUPPLIER_AGENT_ENDPOINT") and os.environ.get("SUPPLIER_AGENT_DEPLOYMENT"),
                     "Live supplier agent run is opt-in")
class LiveReferenceSupplierAgentTests(unittest.TestCase):
    def test_live_agent_reads_asks_and_cannot_submit_without_approval(self):
        from agent_framework import Message
        from agent_framework.openai import OpenAIChatCompletionClient
        from azure.identity import AzureCliCredential
        from procurement_supplier_sdk.agent import create_supplier_agent

        server = LocalServer(self)
        server.publish_limits()
        server.assign("grants", "agent-amber-pine-01", "SYN-LIMIT-001", "submit-offer")
        client = server.client()
        model = OpenAIChatCompletionClient(
            os.environ["SUPPLIER_AGENT_DEPLOYMENT"], azure_endpoint=os.environ["SUPPLIER_AGENT_ENDPOINT"],
            credential=AzureCliCredential(), api_version=os.environ.get("SUPPLIER_AGENT_API_VERSION", "2024-10-21"),
        )
        agent = create_supplier_agent(model, client, "SYN-LIMIT-001", ("view-case", "submit-offer"),
                                      simulated_confirmation="positive")
        session = agent.create_session()
        prompt = ("Read the tender and its clarifications, ask the buyer one clarification question about the "
                  "delivery window, read our offer versions, then submit offer version offer-A-v1 exactly as prepared.")

        async def run():
            first = await agent.run(prompt, session=session)
            requests = list(first.user_input_requests)
            replies = [r.to_function_approval_response(False) for r in requests]
            second = await agent.run(Message(role="user", contents=replies), session=session) if replies else None
            return first, requests, second

        first, requests, second = asyncio.run(run())
        questions = server.officer_questions()
        offers = client.read_offers("SYN-LIMIT-001")
        evidence = {
            "model": {"provider": "azure-openai", "deployment": os.environ["SUPPLIER_AGENT_DEPLOYMENT"],
                      "identity_verified": False},
            "approval_requests": [{"tool": r.function_call.name, "arguments": r.function_call.parse_arguments()}
                                  for r in requests],
            "approval_decision": "rejected",
            "officer_questions": [{"actor": q["actor"], "organisation": q["organisation"], "text": q["text"]}
                                  for q in questions],
            "submissions_after_rejection": offers["submissions"],
            "final_text": (second or first).text,
        }
        if os.environ.get("SUPPLIER_AGENT_LIVE_EVIDENCE"):
            with open(os.environ["SUPPLIER_AGENT_LIVE_EVIDENCE"], "w", encoding="utf-8") as handle:
                json.dump(evidence, handle, indent=2)
        self.assertTrue(questions, "the live agent should ask a clarification through the gateway")
        self.assertTrue(all(q["actor"] == "agent-amber-pine-01" for q in questions))
        self.assertEqual([r.function_call.name for r in requests], ["submit_offer"])
        self.assertEqual(offers["submissions"], [])


if __name__ == "__main__":
    unittest.main()
