import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { FoundryInferenceClient, createInferenceClientFromEnv, InferenceUnavailable } from "../../src/agent-runtime/inference.ts";

async function fakeFoundry(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    const [status, reply] = handler(requests.at(-1));
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(reply));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { requests, endpoint: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const ok = (content) => [200, {
  model: "gpt-4.1-mini-2025-04-14",
  choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
  usage: { prompt_tokens: 21, completion_tokens: 9 },
}];

function client(endpoint, overrides = {}) {
  return new FoundryInferenceClient({
    endpoint, deployment: "gpt-4.1-mini", modelName: "gpt-4.1-mini", modelVersion: "2025-04-14", apiVersion: "2024-10-21",
    getToken: async () => "synthetic-token", ...overrides,
  });
}

test("the Foundry client calls the pinned deployment with an Entra bearer token and a JSON schema", async () => {
  const foundry = await fakeFoundry(() => ok('{"quantity":4}'));
  try {
    const result = await client(foundry.endpoint).complete({
      messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }],
      responseSchema: { name: "test-drafter", schema: { type: "object" } }, maxOutputTokens: 300,
    });
    assert.deepEqual(result, { content: '{"quantity":4}', servedModel: "gpt-4.1-mini-2025-04-14", usage: { inputTokens: 21, outputTokens: 9 } });
    const [request] = foundry.requests;
    assert.equal(request.method, "POST");
    assert.equal(request.url, "/openai/deployments/gpt-4.1-mini/chat/completions?api-version=2024-10-21");
    assert.equal(request.headers.authorization, "Bearer synthetic-token");
    assert.equal(request.headers["api-key"], undefined);
    assert.equal(request.body.temperature, 0);
    assert.equal(request.body.max_tokens, 300);
    assert.deepEqual(request.body.response_format, { type: "json_schema", json_schema: { name: "test-drafter", schema: { type: "object" }, strict: false } });
  } finally {
    foundry.close();
  }
});

test("provider errors, filtered or truncated replies and token failures all surface as InferenceUnavailable", async () => {
  const cases = [
    [() => [429, { error: { code: "429" } }], {}],
    [() => [500, { error: { code: "500" } }], {}],
    [() => [400, { error: { code: "content_filter" } }], {}],
    [() => [200, { model: "m", choices: [{ finish_reason: "length", message: { content: '{"q"' } }] }], {}],
    [() => [200, { model: "m", choices: [{ finish_reason: "content_filter", message: { content: null } }] }], {}],
    [() => ok("{}"), { getToken: async () => { throw new Error("no identity"); } }],
  ];
  for (const [handler, overrides] of cases) {
    const foundry = await fakeFoundry(handler);
    try {
      await assert.rejects(client(foundry.endpoint, overrides).complete({ messages: [{ role: "user", content: "u" }] }), InferenceUnavailable);
    } finally {
      foundry.close();
    }
  }
});

test("a provider prompt-shield rejection is reported as a content-filter block, not an outage", async () => {
  const foundry = await fakeFoundry(() => [400, { error: { code: "content_filter", message: "synthetic filtered prompt text" } }]);
  try {
    await assert.rejects(client(foundry.endpoint).complete({ messages: [{ role: "user", content: "u" }] }), (error) => {
      assert.ok(error instanceof InferenceUnavailable);
      assert.equal(error.message, "Foundry content filter blocked the request");
      return true;
    });
  } finally {
    foundry.close();
  }
});

test("missing or non-HTTPS configuration yields a client that fails closed", async () => {
  const unconfigured = createInferenceClientFromEnv({});
  await assert.rejects(unconfigured.complete({ messages: [] }), InferenceUnavailable);
  const insecure = createInferenceClientFromEnv({
    FOUNDRY_OPENAI_ENDPOINT: "http://foundry.example.test", FOUNDRY_MODEL_DEPLOYMENT: "d", FOUNDRY_MODEL_NAME: "m", FOUNDRY_MODEL_VERSION: "v",
  });
  await assert.rejects(insecure.complete({ messages: [] }), InferenceUnavailable);
  const configured = createInferenceClientFromEnv({
    FOUNDRY_OPENAI_ENDPOINT: "https://synthetic.openai.azure.com/", FOUNDRY_MODEL_DEPLOYMENT: "gpt-4.1-mini",
    FOUNDRY_MODEL_NAME: "gpt-4.1-mini", FOUNDRY_MODEL_VERSION: "2025-04-14",
  });
  assert.deepEqual(configured.binding, {
    provider: "azure-ai-foundry", deployment: "gpt-4.1-mini", modelName: "gpt-4.1-mini", modelVersion: "2025-04-14",
    endpointHost: "synthetic.openai.azure.com",
  });
});
