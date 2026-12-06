import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { FoundryToolChat } from "../../src/campaign/model.ts";
import { ModelUnavailable } from "../../src/campaign/actors.ts";

// Replies are served in order; the last one repeats.
async function fakeEndpoint(replies) {
  const requests = [];
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) { /* drain */ }
    const [status, headers, body] = replies[Math.min(requests.length, replies.length - 1)];
    requests.push(req.url);
    res.writeHead(status, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { requests, endpoint: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

const answer = [200, {}, { model: "served-1", choices: [{ message: { role: "assistant", content: "done" } }], usage: { prompt_tokens: 5, completion_tokens: 1 } }];
const limited = (headers = {}) => [429, headers, { error: { code: "429" } }];

function chat(endpoint, waits) {
  return new FoundryToolChat({ endpoint, deployment: "d", modelName: "m", modelVersion: "1", getToken: async () => "synthetic-token",
    sleep: async (ms) => { waits.push(ms); } });
}

test("a rate-limited synthetic actor waits as the provider asks, then continues, and the waits are counted", async () => {
  const foundry = await fakeEndpoint([limited({ "retry-after": "7" }), limited(), answer]);
  const waits = [];
  try {
    const reply = await chat(foundry.endpoint, waits).complete([{ role: "user", content: "u" }], []);
    assert.equal(reply.message.content, "done");
    assert.deepEqual(waits, [7_000, 20_000], "the provider's wait, then the default when it names none");
    assert.equal(reply.throttled_waits, 2);
    assert.equal(foundry.requests.length, 3);
  } finally { foundry.close(); }
});

test("a very long wait is capped, and a model that stays rate-limited ends as HTTP 429 after a bounded number of waits", async () => {
  const foundry = await fakeEndpoint([limited({ "retry-after": "3600" })]);
  const waits = [];
  try {
    await assert.rejects(chat(foundry.endpoint, waits).complete([{ role: "user", content: "u" }], []),
      (error) => error instanceof ModelUnavailable && /HTTP 429/.test(error.message));
    assert.deepEqual(waits, Array(10).fill(60_000));
    assert.equal(foundry.requests.length, 11);
  } finally { foundry.close(); }
});

test("other provider errors are not retried", async () => {
  const foundry = await fakeEndpoint([[500, { "retry-after": "1" }, { error: { code: "500" } }]]);
  const waits = [];
  try {
    await assert.rejects(chat(foundry.endpoint, waits).complete([{ role: "user", content: "u" }], []), /HTTP 500/);
    assert.equal(foundry.requests.length, 1);
    assert.deepEqual(waits, []);
  } finally { foundry.close(); }
});
