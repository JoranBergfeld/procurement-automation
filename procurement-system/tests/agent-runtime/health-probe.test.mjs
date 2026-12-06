import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runProbes, checkProbeOptions, startSelfFlowProbes, probeSignal, FLOWS, COMPONENTS } from "../../src/monitoring/probe.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function listen(handler) {
  const server = createServer(handler);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, host: `127.0.0.1:${server.address().port}` };
}
async function workspace(run) {
  const app = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", CASE_DB: ":memory:", WORKSPACE_PROFILE: "synthetic" }, stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(app.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).port}`);
  } finally { app.kill(); await once(app, "exit"); }
}
const seen = [];
async function stubs(run) {
  const vault = await listen((req, res) => {
    seen.push(req.url);
    res.writeHead(req.headers.authorization === "Bearer vault-token" ? 200 : 401, { "content-type": "application/json" });
    res.end('{"value":[]}');
  });
  const registry = await listen(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const form = new URLSearchParams(body);
    seen.push(`${req.method} ${req.url} ${form.get("scope") ?? ""}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/oauth2/exchange") return res.end(JSON.stringify({ refresh_token: "refresh" }));
    if (req.url === "/oauth2/token") return res.end(JSON.stringify({ access_token: "access" }));
    res.writeHead(req.url === "/v2/" && req.headers.authorization === "Bearer access" ? 200 : 401).end("{}");
  });
  try {
    await run({
      vaultUri: `http://${vault.host}/`, vaultSecret: "synthetic-access-key", getVaultToken: async () => "vault-token",
      registry: registry.host, registryRepository: "campaign-evidence/test", getRegistryToken: async () => "aad",
    });
  } finally { vault.server.close(); registry.server.close(); }
}
const byName = (results) => Object.fromEntries(results.map((r) => [r.name, r]));

test("drill faults are refused outside test and must name a health-model entity", async () => {
  assert.throws(() => checkProbeOptions({ environment: "qualification", fault: "sql" }), /test-only/);
  assert.throws(() => checkProbeOptions({ environment: "test", fault: "app" }), /must name/);
  await assert.rejects(runProbes({ environment: "prod-sim", flows: false, fault: "award" }), /test-only/);
  checkProbeOptions({ environment: "test", fault: "sql-failover-group" });
});

test("component probes read metadata only and report undeployed components as not configured", async () => {
  await stubs(async (endpoints) => {
    const results = byName(await runProbes({ environment: "test", flows: false, ...endpoints,
      sql: async () => ({ server: "sql-a", version: 7 }) }));
    assert.deepEqual(Object.keys(results), ["sql", "sql-failover-group", "key-vault", "evidence-registry", "x-road", "fabric-refresh"],
      "a scale-to-zero schedule neither wakes the app nor calls a model");
    assert.equal(results.sql.outcome, "completed");
    assert.equal(results["key-vault"].outcome, "completed");
    assert.equal(results["evidence-registry"].outcome, "completed");
    for (const name of ["sql-failover-group", "x-road", "fabric-refresh"]) assert.equal(results[name].outcome, "not-configured", name);
    assert.ok(seen.includes("/secrets/synthetic-access-key/versions?maxresults=1&api-version=7.4"), "only version metadata is read");
    assert.ok(seen.includes("POST /oauth2/token repository:campaign-evidence/test:pull"), "registry sign-in asks for pull only");
    assert.ok(!seen.some((url) => /\/secrets\/[^/]+(\?|$)|push|tags\/list|manifests/.test(url)));
  });
});

test("the failover group is healthy only when the secondary reaches the primary version", async () => {
  const reader = (secondaryVersions) => async (server) => server
    ? { server: "sql-b", version: secondaryVersions.shift() } : { server: "sql-a", version: 5 };
  const run = (sql, catchUp) => runProbes({ environment: "test", flows: false, sql, geoPartners: ["sql-a", "sql-b"], failoverCatchUpMs: catchUp });
  assert.equal(byName(await run(reader([4, 5]), 10_000))["sql-failover-group"].outcome, "completed");
  const behind = byName(await run(reader([4]), 0))["sql-failover-group"];
  assert.deepEqual([behind.outcome, behind.reason], ["failed", "secondary-behind"]);
  const foreign = byName(await run(async () => ({ server: "sql-x", version: 1 }), 0))["sql-failover-group"];
  assert.deepEqual([foreign.outcome, foreign.reason], ["failed", "primary-not-a-geo-partner"]);
});

test("flow probes read every core flow on the real workspace, and a drilled entity fails alone", async () => {
  await workspace(async (target) => {
    const healthy = byName(await runProbes({ environment: "test", flows: true, target, accessKey: "synthetic" }));
    assert.equal(healthy["container-app"].outcome, "completed");
    for (const flow of Object.keys(FLOWS)) assert.deepEqual([flow, healthy[flow].outcome], [flow, "completed"]);

    const drilled = byName(await runProbes({ environment: "test", flows: true, target, accessKey: "synthetic", fault: "negotiate" }));
    assert.deepEqual([drilled.negotiate.outcome, drilled.negotiate.reason, drilled.negotiate.fault], ["failed", "http-404", true]);
    assert.ok(Object.keys(FLOWS).filter((f) => f !== "negotiate").every((f) => drilled[f].outcome === "completed"));
  });
  await stubs(async (endpoints) => {
    const results = byName(await runProbes({ environment: "test", flows: false, ...endpoints, fault: "key-vault" }));
    assert.deepEqual([results["key-vault"].outcome, results["key-vault"].reason, results["key-vault"].fault], ["failed", "fault-injected", true]);
    assert.equal(results["evidence-registry"].outcome, "completed");
  });
  // Every component can be drilled, including ones without a live probe or deployment, to prove its path to the alert.
  for (const component of COMPONENTS) {
    const results = byName(await runProbes({ environment: "test", flows: false, fault: component }));
    assert.deepEqual([component, results[component].outcome, results[component].fault], [component, "failed", true]);
  }
});

test("an awake scale-to-zero replica reads only its own flows over loopback", async () => {
  assert.throws(() => startSelfFlowProbes({ environment: "test", target: "https://app.example.invalid", accessKey: "k", emit() {} }), /loopback/);
  await workspace(async (target) => {
    const emitted = [];
    const round = new Promise((done) => {
      const stop = startSelfFlowProbes({ environment: "test", target, accessKey: "synthetic", firstDelayMs: 0, intervalMs: 60_000,
        emit: (result) => { emitted.push(result); if (emitted.length === Object.keys(FLOWS).length) { stop(); done(); } } });
    });
    await round;
    assert.deepEqual(emitted.map((r) => [r.kind, r.name, r.outcome, r.fault]), Object.keys(FLOWS).map((f) => ["flow", f, "completed", false]),
      "no component, liveness or model check runs in-process");
    assert.deepEqual(probeSignal(emitted[0])[0], "flow.probe");
    assert.equal(probeSignal(emitted[0])[1]["flow.name"], "create-approve");
  });
});
test("self flow probes target a bound mock listener or are skipped and reported", async () => {
  const { selfProbeTarget } = await import("../../src/officer-workspace/server.ts");
  const base = { enabled: true, accessKey: "k", mainPort: 4000 };
  assert.equal(selfProbeTarget({ ...base, enabled: false, auth: "entra" }), undefined);
  assert.deepEqual(selfProbeTarget({ ...base, auth: "entra" }), { skipped: "no-mock-listener" });
  assert.deepEqual(selfProbeTarget({ ...base, accessKey: undefined, auth: "mock" }), { skipped: "no-access-key" });
  assert.deepEqual(selfProbeTarget({ ...base, auth: "entra", harnessPort: 41234 }), { target: "http://127.0.0.1:41234" });
  assert.deepEqual(selfProbeTarget({ ...base, auth: "mock" }), { target: "http://127.0.0.1:4000" });
});
test("flow probes commit no checkpoint, and a read-only probe that would write fails instead of dropping the write", async () => {
  const profile = process.env.WORKSPACE_PROFILE;
  process.env.WORKSPACE_PROFILE = "synthetic";
  const { openCheckpointWorkspace } = await import("../../src/storage/checkpoint.ts");
  const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
  const { serveReadOnlyRequest } = await import("../../src/storage/http.ts");
  const { createOfficerServer, healthProbeRead } = await import("../../src/officer-workspace/server.ts");
  let image = { version: 0, bytes: Buffer.alloc(0) };
  let commits = 0;
  let version;
  const store = await openCheckpointWorkspace({
    async load() { return image; },
    async version() { return version ? version() : image.version; },
    async compareExchange(version, bytes) {
      if (version !== image.version) throw new Error("Checkpoint conflict");
      commits++;
      image = { version: version + 1, bytes };
    },
    async close() {},
  }, initializeWorkspace);
  const officer = createOfficerServer(store);
  const writer = createServer((req, res) => serveReadOnlyRequest(store, req, res, async (db, response) => {
    db.exec("CREATE TABLE IF NOT EXISTS probe_audit (at TEXT); INSERT INTO probe_audit VALUES ('now')");
    response.writeHead(200).end("written");
  }).catch(() => { res.writeHead(500).end(); }));
  try {
    await store.run(() => {});
    const seeded = commits;
    await new Promise((r) => officer.listen(0, "127.0.0.1", r));
    const target = `http://127.0.0.1:${officer.address().port}`;
    const results = await runProbes({ environment: "test", flows: true, components: false, target, accessKey: "synthetic" });
    assert.deepEqual(results.map(({ name, outcome }) => [name, outcome]), Object.keys(FLOWS).map((name) => [name, "completed"]));
    assert.equal(commits, seeded, "a probe round commits no checkpoint");
    const ordinary = await fetch(`${target}/cases`, { headers: { "x-synthetic-access-key": "synthetic", authorization: "Bearer officer-case-001" } });
    assert.equal(ordinary.status, 200);
    assert.equal(commits, seeded + 1, "ordinary reads still commit");

    // The header alone selects nothing: off the exact health-flow read it is served, and committed, as usual.
    const key = { "x-synthetic-access-key": "synthetic", "x-health-probe": "read-only" };
    for (const [path, headers] of [
      ["/cases?probe=1", { authorization: "Bearer officer-case-001" }],
      ["/cases/SYN-LIMIT-001", { authorization: "Bearer officer-case-001" }],
      ["/cases", { authorization: "Bearer supplier-case-001" }],
      ["/not-a-health-flow", {}],
      ["/not-a-health-flow", { cookie: "mock_session=officer-case-001" }],
      ["/cases", { cookie: "mock_session=officer-case-001" }],
    ]) {
      const before = commits;
      await (await fetch(`${target}${path}`, { headers: { ...key, ...headers } })).arrayBuffer();
      assert.equal(commits, before + 1, `${path} ${JSON.stringify(headers)} is not a probe read`);
      assert.equal(healthProbeRead({ method: "GET", url: path, headers: { ...key, ...headers } }), false, `${path} ${JSON.stringify(headers)}`);
    }
    const probeRequest = (headers, method = "GET") => ({ method, url: "/cases", headers: { ...key, authorization: "Bearer officer-case-001", ...headers } });
    assert.equal(healthProbeRead(probeRequest({})), true);
    assert.equal(healthProbeRead(probeRequest({ "x-synthetic-tender-workspace": "SYN-LIMIT-001" })), false, "tender workspaces are never probe reads");
    assert.equal(healthProbeRead(probeRequest({}, "POST")), false);
    assert.equal(healthProbeRead(probeRequest({ "x-health-probe": "yes" })), false);

    // A commit by another replica while the probe reads (a revocation, say) refuses the answer, as the CAS would.
    const fenced = commits;
    let racing = Infinity;
    version = async () => { if (racing-- > 0) image = { version: image.version + 1, bytes: image.bytes }; return image.version; };
    const raced = await runProbes({ environment: "test", flows: true, components: false, target, accessKey: "synthetic" });
    assert.ok(raced.every(({ outcome, reason }) => outcome === "failed" && reason === "http-500"), "no answer is released past a newer checkpoint");
    racing = 1;
    const retried = await fetch(`${target}/cases`, { headers: { ...key, authorization: "Bearer officer-case-001" } });
    assert.equal(retried.status, 200, "one interleaved commit is retried on the newer checkpoint");
    assert.equal(commits, fenced, "the fence itself writes nothing");
    version = undefined;
    await new Promise((r) => writer.listen(0, "127.0.0.1", r));
    const write = await fetch(`http://127.0.0.1:${writer.address().port}/`, { headers: { "x-health-probe": "read-only" } });
    assert.equal(write.status, 500, "a write on the probe path fails the probe");
    assert.equal(commits, fenced);
    assert.equal(await store.run((db) => db.prepare("SELECT name FROM sqlite_master WHERE name = 'probe_audit'").get()), undefined);
  } finally {
    officer.close(); writer.close();
    await store.close();
    if (profile === undefined) delete process.env.WORKSPACE_PROFILE; else process.env.WORKSPACE_PROFILE = profile;
  }
});