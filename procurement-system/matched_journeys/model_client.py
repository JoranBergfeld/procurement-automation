"""Azure OpenAI chat-completions client for the model-driven supplier actor.

Only standard-library HTTP is used. The client never claims a verified model identity:
the provider-reported model name is recorded as served-name evidence only.
"""
import json
import os
import urllib.error
import urllib.parse
import urllib.request

from .journeys import ModelUnavailable

DEFAULT_API_VERSION = "2024-10-21"
REASONING_EFFORTS = ("none", "minimal", "low", "medium", "high", "xhigh")


class AzureOpenAIChatClient:
    def __init__(self, *, endpoint, deployment, api_version=DEFAULT_API_VERSION, api_key=None, bearer_token=None,
                 temperature=0, reasoning_effort=None, timeout=60):
        if not api_key and not bearer_token:
            raise ValueError("An API key or bearer token is required")
        if reasoning_effort is not None and reasoning_effort not in REASONING_EFFORTS:
            raise ValueError("Unknown reasoning effort")
        self.endpoint = endpoint.rstrip("/")
        self.deployment = deployment
        self.api_version = api_version
        # Reasoning models (GPT-5 and later) accept temperature 0 only while reasoning is off.
        self.temperature = temperature if reasoning_effort in (None, "none") else None
        self.reasoning_effort = reasoning_effort
        self.timeout = timeout
        self._auth = {"api-key": api_key} if api_key else {"Authorization": f"Bearer {bearer_token}"}

    def describe(self):
        return {
            "provider": "azure-openai",
            "name": self.deployment,
            "version": "unknown",
            "identity_verified": False,
            "settings": {**self._sampling(), "api_version": self.api_version,
                         "endpoint_host": urllib.parse.urlsplit(self.endpoint).hostname},
        }

    def _sampling(self):
        settings = {} if self.temperature is None else {"temperature": self.temperature}
        if self.reasoning_effort is not None:
            settings["reasoning_effort"] = self.reasoning_effort
        return settings

    def complete(self, messages, tools):
        url = (f"{self.endpoint}/openai/deployments/{urllib.parse.quote(self.deployment)}/chat/completions"
               f"?api-version={urllib.parse.quote(self.api_version)}")
        body = {"messages": messages, **self._sampling()}
        if tools:
            body["tools"] = tools
        request = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                         headers={"Content-Type": "application/json", **self._auth})
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                payload = json.loads(response.read())
        except urllib.error.HTTPError as error:
            raise ModelUnavailable(f"Model endpoint returned HTTP {error.code}") from None
        except (urllib.error.URLError, OSError, ValueError) as error:
            raise ModelUnavailable(f"Model endpoint unreachable: {type(error).__name__}") from None
        try:
            message = payload["choices"][0]["message"]
        except (KeyError, IndexError, TypeError):
            raise ModelUnavailable("Model endpoint returned no completion choice") from None
        return {"message": message, "usage": payload.get("usage") or {}, "model": payload.get("model")}


def from_env(environ=None):
    """Return a configured client, or None when the model runtime is not configured."""
    environ = os.environ if environ is None else environ
    endpoint = environ.get("MATCH_MODEL_ENDPOINT")
    deployment = environ.get("MATCH_MODEL_DEPLOYMENT")
    api_key = environ.get("MATCH_MODEL_API_KEY")
    bearer = environ.get("MATCH_MODEL_BEARER_TOKEN")
    if not (endpoint and deployment and (api_key or bearer)):
        return None
    return AzureOpenAIChatClient(endpoint=endpoint, deployment=deployment,
                                 api_version=environ.get("MATCH_MODEL_API_VERSION", DEFAULT_API_VERSION),
                                 api_key=api_key, bearer_token=bearer,
                                 reasoning_effort=environ.get("MATCH_MODEL_REASONING_EFFORT") or None)
