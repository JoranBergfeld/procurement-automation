import json
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent))

from matched_journeys.journeys import ModelUnavailable  # noqa: E402
from matched_journeys.model_client import AzureOpenAIChatClient, from_env  # noqa: E402


class StubProvider(BaseHTTPRequestHandler):
    status = 200
    seen = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        StubProvider.seen.append({"path": self.path, "headers": {k.lower(): v for k, v in self.headers.items()}, "body": body})
        payload = {
            "model": "gpt-served-2026",
            "choices": [{"message": {"role": "assistant", "content": None, "tool_calls": [
                {"id": "c1", "type": "function", "function": {"name": "view_my_offers", "arguments": "{}"}}]}}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 3},
        }
        data = json.dumps(payload if self.status == 200 else {"error": "busy"}).encode()
        self.send_response(self.status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


class AzureOpenAIChatClientTest(unittest.TestCase):
    def setUp(self):
        StubProvider.seen = []
        StubProvider.status = 200
        self.server = HTTPServer(("127.0.0.1", 0), StubProvider)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.endpoint = f"http://127.0.0.1:{self.server.server_port}"

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def client(self, **auth):
        return AzureOpenAIChatClient(endpoint=self.endpoint, deployment="supplier-actor", api_version="2024-10-21",
                                     **auth)

    def test_sends_chat_completion_with_tools_and_returns_message_usage_and_served_model(self):
        result = self.client(api_key="k").complete([{"role": "user", "content": "hi"}],
                                                   [{"type": "function", "function": {"name": "view_my_offers"}}])

        request = StubProvider.seen[0]
        self.assertEqual(request["path"], "/openai/deployments/supplier-actor/chat/completions?api-version=2024-10-21")
        self.assertEqual(request["headers"]["api-key"], "k")
        self.assertEqual(request["body"]["tools"][0]["function"]["name"], "view_my_offers")
        self.assertEqual(result["message"]["tool_calls"][0]["function"]["name"], "view_my_offers")
        self.assertEqual(result["usage"], {"prompt_tokens": 12, "completion_tokens": 3})
        self.assertEqual(result["model"], "gpt-served-2026")

    def test_bearer_token_is_used_when_no_key(self):
        self.client(bearer_token="t").complete([], [])
        self.assertEqual(StubProvider.seen[0]["headers"]["authorization"], "Bearer t")

    def test_provider_error_is_model_unavailable(self):
        StubProvider.status = 503
        with self.assertRaises(ModelUnavailable):
            self.client(api_key="k").complete([], [])

    def test_describe_does_not_claim_verified_identity_or_expose_credentials(self):
        described = json.dumps(self.client(api_key="secret-key").describe())
        self.assertIn("supplier-actor", described)
        self.assertNotIn("secret-key", described)
        self.assertFalse(json.loads(described)["identity_verified"])

    def test_reasoning_effort_is_sent_and_temperature_kept_only_without_reasoning(self):
        AzureOpenAIChatClient(endpoint=self.endpoint, deployment="d", api_key="k", reasoning_effort="none").complete([], [])
        AzureOpenAIChatClient(endpoint=self.endpoint, deployment="d", api_key="k", reasoning_effort="low").complete([], [])
        self.client(api_key="k").complete([], [])
        none, low, unset = (seen["body"] for seen in StubProvider.seen)
        self.assertEqual((none["reasoning_effort"], none["temperature"]), ("none", 0))
        self.assertEqual(low["reasoning_effort"], "low")
        self.assertNotIn("temperature", low)
        self.assertNotIn("reasoning_effort", unset)
        configured = from_env({"MATCH_MODEL_ENDPOINT": self.endpoint, "MATCH_MODEL_DEPLOYMENT": "d",
                               "MATCH_MODEL_API_KEY": "k", "MATCH_MODEL_REASONING_EFFORT": "low"})
        self.assertEqual(configured.describe()["settings"]["reasoning_effort"], "low")
        self.assertNotIn("temperature", configured.describe()["settings"])
        with self.assertRaises(ValueError):
            AzureOpenAIChatClient(endpoint=self.endpoint, deployment="d", api_key="k", reasoning_effort="extreme")

    def test_from_env_returns_none_when_unconfigured(self):
        self.assertIsNone(from_env({}))
        configured = from_env({"MATCH_MODEL_ENDPOINT": self.endpoint, "MATCH_MODEL_DEPLOYMENT": "d",
                               "MATCH_MODEL_API_KEY": "k"})
        self.assertIsInstance(configured, AzureOpenAIChatClient)


if __name__ == "__main__":
    unittest.main()
