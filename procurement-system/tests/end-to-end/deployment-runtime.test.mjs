import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const accessKey = "synthetic-test-access-key-0123456789abcdef";
const privateMode = {
  SYNTHETIC_PRIVATE_DEPLOYMENT: "internal-container-apps",
  SYNTHETIC_ONLY: "true",
  REAL_RIA_CONNECTION: "false",
  SYNTHETIC_ACCESS_KEY: accessKey,
  DEPLOYMENT_ENVIRONMENT: "test",
  RELEASE_IMAGE: "crsynthetic.azurecr.io/procurement/officer-workspace@sha256:" + "a".repeat(64),
  AGENT_VERSION: "DEPLOY-001-AGENT-V1",
  // Deployed workloads refuse to start without telemetry; this endpoint is unroutable, so nothing is exported.
  APPLICATIONINSIGHTS_CONNECTION_STRING: "InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:9/",
  AZURE_CLIENT_ID: "99999999-2222-4333-8444-555555555555",
  APPLICATIONINSIGHTS_STATSBEAT_DISABLED: "true",
};

async function start(extraEnv) {
  const directory = await mkdtemp(join(tmpdir(), "deploy-runtime-"));
  const env = { ...process.env, CASE_DB: join(directory, "cases.sqlite"), PORT: "0", ...extraEnv };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const child = spawn(process.execPath, [resolve(root, "src/officer-workspace/server.ts")], { env });
  const result = await new Promise((resolveStart) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      const line = stdout.split("\n")[0];
      if (stdout.includes("\n")) resolveStart({ started: JSON.parse(line) });
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("exit", (code) => resolveStart({ exitCode: code, stderr }));
  });
  return {
    ...result,
    async stop() {
      child.kill();
      await new Promise((r) => (child.exitCode === null ? child.on("exit", r) : r()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

test("private deployment mode refuses to start without a synthetic access key", async () => {
  const server = await start({ ...privateMode, SYNTHETIC_ACCESS_KEY: undefined });
  await server.stop();
  assert.notEqual(server.exitCode, 0);
  assert.equal(server.started, undefined);
  assert.match(server.stderr, /SYNTHETIC_ACCESS_KEY/);
});

test("private deployment mode refuses to start unless synthetic-only controls are set", async () => {
  for (const override of [{ SYNTHETIC_ONLY: "false" }, { REAL_RIA_CONNECTION: "true" }, { SYNTHETIC_PRIVATE_DEPLOYMENT: "public" }]) {
    const server = await start({ ...privateMode, ...override });
    await server.stop();
    assert.equal(server.started, undefined, JSON.stringify(override));
    assert.notEqual(server.exitCode, 0);
  }
});

test("without private deployment configuration the server stays on loopback", async () => {
  const server = await start({ SYNTHETIC_PRIVATE_DEPLOYMENT: undefined });
  await server.stop();
  assert.equal(server.started.host, "127.0.0.1");
});

test("private deployment mode requires the access key on every request except health", async () => {
  const server = await start(privateMode);
  try {
    assert.equal(server.started.host, "0.0.0.0");
    const base = `http://127.0.0.1:${server.started.port}`;
    const health = await fetch(`${base}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { status: "ok", synthetic_only: true });
    const headHealth = await fetch(`${base}/healthz`, { method: "HEAD" });
    assert.equal(headHealth.status, 200);
    assert.equal(await headHealth.text(), "");
    assert.equal((await fetch(`${base}/`)).status, 401);
    assert.equal((await fetch(`${base}/`, { headers: { "x-synthetic-access-key": "wrong" } })).status, 401);
    const release = await fetch(`${base}/deployment/release`, { headers: { "x-synthetic-access-key": accessKey } });
    assert.equal(release.status, 200);
    assert.deepEqual(await release.json(), {
      environment: "test",
      image: privateMode.RELEASE_IMAGE,
      agent_version: "DEPLOY-001-AGENT-V1",
      synthetic_only: true,
      self_reported: true,
    });
  } finally {
    await server.stop();
  }
});

// Mimics Container Apps scaling from zero: the first request stalls, the next gets 503, then traffic reaches the app.
async function coldStartProxy(upstream) {
  const { createServer } = await import("node:http");
  let releaseCalls = 0;
  const proxy = createServer(async (req, res) => {
    if (req.url === "/deployment/release" && ++releaseCalls <= 2) {
      if (releaseCalls === 1) return; // never answered; the client must time out and retry
      res.writeHead(503).end();
      return;
    }
    const body = await new Promise((r) => { let data = ""; req.on("data", (c) => { data += c; }); req.on("end", () => r(data)); });
    const forwarded = await fetch(new URL(req.url, upstream), { method: req.method, headers: req.headers, body: body || undefined, redirect: "manual" });
    res.writeHead(forwarded.status, Object.fromEntries(forwarded.headers)).end(Buffer.from(await forwarded.arrayBuffer()));
  });
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${proxy.address().port}`, calls: () => releaseCalls, close: () => { proxy.closeAllConnections(); proxy.close(); } };
}

test("the private journey waits for a scaled-to-zero app to warm up instead of failing on the first stalled request", async () => {
  const server = await start(privateMode);
  const proxy = await coldStartProxy(`http://127.0.0.1:${server.started.port}`);
  try {
    const run = await journey({
      JOURNEY_TARGET_URL: proxy.url, SYNTHETIC_ACCESS_KEY: accessKey, EXPECTED_RELEASE_IMAGE: privateMode.RELEASE_IMAGE,
      JOURNEY_ATTEMPT_TIMEOUT_MS: "500", JOURNEY_WARMUP_SECONDS: "20",
    });
    assert.equal(run.report.status, "succeeded", JSON.stringify(run.report));
    assert.equal(proxy.calls(), 3);
  } finally {
    proxy.close();
    await server.stop();
  }
});

async function journey(env) {
  const child = spawn(process.execPath, [resolve(root, "src/deployment/journey.ts")], { env: { ...process.env, ...env } });
  let stdout = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  const exitCode = await new Promise((r) => child.on("exit", r));
  return { exitCode, report: JSON.parse(stdout.trim().split("\n").at(-1)) };
}

test("the private journey creates and reads back a synthetic case on the expected release", async () => {
  const server = await start(privateMode);
  try {
    const target = { JOURNEY_TARGET_URL: `http://127.0.0.1:${server.started.port}`, SYNTHETIC_ACCESS_KEY: accessKey };
    const ok = await journey({ ...target, EXPECTED_RELEASE_IMAGE: privateMode.RELEASE_IMAGE });
    assert.equal(ok.exitCode, 0);
    assert.equal(ok.report.status, "succeeded");
    assert.match(ok.report.case_reference, /^JOURNEY-\d+-SYNTHETIC$/);
    assert.equal(ok.report.release.image, privateMode.RELEASE_IMAGE);

    const wrongRelease = await journey({ ...target, EXPECTED_RELEASE_IMAGE: privateMode.RELEASE_IMAGE.replace(/a{64}$/, "b".repeat(64)) });
    assert.notEqual(wrongRelease.exitCode, 0);
    assert.equal(wrongRelease.report.status, "failed");
    assert.match(wrongRelease.report.reason, /release/);

    const wrongKey = await journey({ ...target, SYNTHETIC_ACCESS_KEY: "wrong", EXPECTED_RELEASE_IMAGE: privateMode.RELEASE_IMAGE });
    assert.notEqual(wrongKey.exitCode, 0);
    assert.match(wrongKey.report.reason, /401/);
  } finally {
    await server.stop();
  }
});
