import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { FoundryInferenceClient, createInferenceClientFromEnv, InferenceUnavailable } from "../../src/agent-runtime/inference.ts";

async function fakeFoundry(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    const [status, reply, headers = {}] = handler(requests.at(-1));
    res.writeHead(status, { "content-type": "application/json", ...headers });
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
    getToken: async () => "synthetic-token", sleep: async () => {}, ...overrides,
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

test("a GPT-5 family model gets max_completion_tokens and an explicit reasoning effort; temperature only without reasoning", async () => {
  const foundry = await fakeFoundry(() => ok("{}"));
  try {
    const gpt5 = { deployment: "gpt-5.4-mini", modelName: "gpt-5.4-mini", modelVersion: "2026-03-17" };
    await client(foundry.endpoint, gpt5).complete({ messages: [], maxOutputTokens: 300 });
    await client(foundry.endpoint, { ...gpt5, reasoningEffort: "low" }).complete({ messages: [], maxOutputTokens: 300 });
    await client(foundry.endpoint, gpt5).complete({ messages: [] });
    const [none, low, unbounded] = foundry.requests.map((request) => request.body);
    assert.equal(none.max_tokens, undefined, "GPT-5 models reject max_tokens");
    assert.equal(none.max_completion_tokens, 300);
    assert.equal(none.reasoning_effort, "none");
    assert.equal(none.temperature, 0, "without reasoning the model still accepts a deterministic temperature");
    assert.equal(low.reasoning_effort, "low");
    assert.equal("temperature" in low, false, "with reasoning only the default temperature is accepted");
    assert.equal("max_completion_tokens" in unbounded, false);
  } finally {
    foundry.close();
  }
  assert.throws(() => client("https://synthetic.openai.azure.com", { modelName: "gpt-5.4-mini", reasoningEffort: "extreme" }),
    InferenceUnavailable);
  assert.throws(() => client("https://synthetic.openai.azure.com", { reasoningEffort: "low" }), InferenceUnavailable,
    "a reasoning effort for a model without reasoning is a configuration error");
  const env = { FOUNDRY_OPENAI_ENDPOINT: "https://synthetic.openai.azure.com/", FOUNDRY_MODEL_DEPLOYMENT: "gpt-5.4-mini",
    FOUNDRY_MODEL_NAME: "gpt-5.4-mini", FOUNDRY_MODEL_VERSION: "2026-03-17" };
  await assert.rejects(createInferenceClientFromEnv({ ...env, FOUNDRY_MODEL_REASONING_EFFORT: "extreme" }).complete({ messages: [] }),
    InferenceUnavailable);
  assert.equal(createInferenceClientFromEnv({ ...env, FOUNDRY_MODEL_REASONING_EFFORT: "low" }).binding.modelName, "gpt-5.4-mini");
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

test("usage and cached tokens are retained even when a provider reply is truncated or refused", async () => {
  for (const [status, payload] of [
    [200, { model: "observed-model", choices: [{ finish_reason: "length", message: { content: "partial" } }],
      usage: { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 30 } } }],
    [400, { model: "observed-model", error: { code: "content_filter" },
      usage: { prompt_tokens: 120, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 30 } } }],
  ]) {
    const foundry = await fakeFoundry(() => [status, payload]);
    try {
      await assert.rejects(client(foundry.endpoint).complete({ messages: [] }), (error) => {
        assert.ok(error instanceof InferenceUnavailable);
        assert.equal(error.servedModel, "observed-model");
        assert.deepEqual(error.usage, { inputTokens: 120, outputTokens: 20, cachedInputTokens: 30 });
        assert.doesNotMatch(error.message, /partial/);
        return true;
      });
    } finally { foundry.close(); }
  }
});

test("invalid token counts are not reported as measured usage", async () => {
  for (const usage of [
    { prompt_tokens: -1, completion_tokens: 2 },
    { prompt_tokens: 1.5, completion_tokens: 2 },
    { prompt_tokens: 1, completion_tokens: "2" },
  ]) {
    const foundry = await fakeFoundry(() => [200, { ...ok("{}")[1], usage }]);
    try { assert.equal((await client(foundry.endpoint).complete({ messages: [] })).usage, null); }
    finally { foundry.close(); }
  }
  const foundry = await fakeFoundry(() => [200, { ...ok("{}")[1],
    usage: { prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 11 } } }]);
  try {
    assert.deepEqual((await client(foundry.endpoint).complete({ messages: [] })).usage, { inputTokens: 10, outputTokens: 2 });
  } finally { foundry.close(); }
});

test("a rate-limited agent request waits briefly as the provider asks and is then answered; a lasting limit fails closed", async () => {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  const recovering = await fakeFoundry((request) => recovering.requests.length < 3 ? [429, { error: { code: "429" } }, recovering.requests.length === 1 ? { "retry-after": "4" } : {}] : ok("{}"));
  try {
    const result = await client(recovering.endpoint, { sleep }).complete({ messages: [{ role: "user", content: "u" }] });
    assert.equal(result.content, "{}");
    assert.deepEqual(result.usage, { inputTokens: 21, outputTokens: 9, unmeasuredRetryAttempts: 2 });
    assert.deepEqual(waits, [4_000, 5_000], "the provider's wait, then the default when it names none");
    assert.equal(recovering.requests.length, 3);
  } finally { recovering.close(); }

  waits.length = 0;
  const lasting = await fakeFoundry(() => [429, { error: { code: "429" } }, { "retry-after": "600" }]);
  try {
    await assert.rejects(client(lasting.endpoint, { sleep }).complete({ messages: [{ role: "user", content: "u" }] }), (error) => {
      assert.ok(error instanceof InferenceUnavailable);
      assert.equal(error.message, "Foundry returned HTTP 429");
      return true;
    });
    assert.deepEqual(waits, [20_000, 20_000], "an officer's request never waits longer than this for a rate limit");
    assert.equal(lasting.requests.length, 3);
  } finally { lasting.close(); }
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

test("central local inference credentials select the exact CLI subscription and enforce the configured token tenant", async () => {
  const tenantId = "11111111-1111-1111-1111-111111111111";
  const subscription = "22222222-2222-2222-2222-222222222222";
  const names = ["PATH", "FOUNDRY_TEST_NODE", "FOUNDRY_TEST_TENANT", "FOUNDRY_TEST_SUBSCRIPTION", "FOUNDRY_TEST_TOKEN", "AZURE_TOKEN_CREDENTIALS"];
  const before = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  process.env.PATH = `${fileURLToPath(new URL("./fixtures", import.meta.url))}${delimiter}${process.env.PATH}`;
  process.env.FOUNDRY_TEST_NODE = process.execPath;
  process.env.FOUNDRY_TEST_TENANT = tenantId;
  process.env.FOUNDRY_TEST_SUBSCRIPTION = subscription;
  delete process.env.FOUNDRY_TEST_TOKEN;
  process.env.AZURE_TOKEN_CREDENTIALS = "AzureCliCredential";
  const foundry = await fakeFoundry(() => ok("{}"));
  try {
    const configured = createInferenceClientFromEnv({
      FOUNDRY_OPENAI_ENDPOINT: foundry.endpoint, FOUNDRY_MODEL_DEPLOYMENT: "fake",
      FOUNDRY_MODEL_NAME: "fake", FOUNDRY_MODEL_VERSION: "1",
      AZURE_TENANT_ID: tenantId, FOUNDRY_AZURE_SUBSCRIPTION_ID: subscription,
    });
    const result = await configured.complete({ messages: [{ role: "user", content: "synthetic" }] });
    assert.equal(result.content, "{}");
    const expectedToken = `e30.${Buffer.from(JSON.stringify({ tid: tenantId })).toString("base64url")}.synthetic`;
    assert.equal(foundry.requests[0].headers.authorization, `Bearer ${expectedToken}`);
    for (const token of [
      "synthetic-opaque-token", "e30.invalid-json.synthetic", "e30.e30.synthetic",
      `e30.${Buffer.from(JSON.stringify({ tid: "33333333-3333-3333-3333-333333333333" })).toString("base64url")}.synthetic`,
    ]) {
      process.env.FOUNDRY_TEST_TOKEN = token;
      await assert.rejects(configured.complete({ messages: [{ role: "user", content: "synthetic" }] }), InferenceUnavailable);
      assert.equal(foundry.requests.length, 1, "a wrong or unverifiable token tenant never reaches inference");
    }
  } finally {
    foundry.close();
    for (const name of names) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
});

test("partial, invalid or conflicting local CLI settings fail closed rather than using the default subscription", async () => {
  const tenant = "11111111-1111-1111-1111-111111111111";
  const subscription = "22222222-2222-2222-2222-222222222222";
  const foundry = await fakeFoundry(() => ok("{}"));
  const config = { FOUNDRY_OPENAI_ENDPOINT: foundry.endpoint, FOUNDRY_MODEL_DEPLOYMENT: "fake", FOUNDRY_MODEL_NAME: "fake", FOUNDRY_MODEL_VERSION: "1" };
  try {
    for (const local of [
      { AZURE_TENANT_ID: tenant },
      { FOUNDRY_AZURE_SUBSCRIPTION_ID: subscription },
      { AZURE_TENANT_ID: tenant, FOUNDRY_AZURE_SUBSCRIPTION_ID: "" },
      { AZURE_TENANT_ID: "invalid", FOUNDRY_AZURE_SUBSCRIPTION_ID: subscription },
      { AZURE_TENANT_ID: tenant, FOUNDRY_AZURE_SUBSCRIPTION_ID: subscription, AZURE_CLIENT_ID: "managed-identity" },
    ]) {
      const inference = createInferenceClientFromEnv({ ...config, ...local });
      await assert.rejects(inference.complete({ messages: [] }), InferenceUnavailable);
    }
    assert.equal(foundry.requests.length, 0);
    const managed = createInferenceClientFromEnv({ ...config, AZURE_CLIENT_ID: "managed-identity", AZURE_TENANT_ID: tenant });
    assert.ok(managed instanceof FoundryInferenceClient);
  } finally { foundry.close(); }
});
