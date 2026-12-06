import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { deliveryRuleContext } from "../../src/campaign/fixtures/negotiation.ts";
import { noticeContexts as syntheticNoticeContexts } from "../../src/campaign/fixtures/notice-contexts.ts";
import { negotiationRules } from "../../src/officer-workspace/negotiation-rules.ts";
import { noticeContextHash } from "../../src/officer-workspace/notice-validation.ts";
import { canonical } from "../../src/officer-workspace/evidence-delivery.ts";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { resolveAuthConfig } from "../../src/identity/config.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { createMemoryCaseLedger, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import { CASE_PARTITION_STUB, casePartitionedCases, requireCasePartitions } from "../../src/storage/case-partitions.ts";
import { SHARED_CASE_PARTITION, seedCasePartition } from "../../src/storage/case-workspaces.ts";
import { fakeProductInference } from "../campaign/support.mjs";
import { pauseAgents } from "../../src/agent-runtime/runtime.ts";
import { journaledInference, sqliteCallJournal } from "../../src/agent-runtime/call-journal.ts";
import { OUTCOME_REGISTER_DATASET, seedReportingSourceRegisters } from "../../src/campaign/fixtures/reporting-registers.ts";
import { sourceRegisterReport } from "../../src/reporting/source-registers.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const tenant = "24eab5ed-cc38-4964-b9d4-e6c478353360";
const clientId = "11111111-2222-4333-8444-555555555555";
const publicBaseUrl = "http://127.0.0.1:65001";
const accessKey = "synthetic-test-access-key-0123456789abcdef";
const oid = {
  platform: "aaaaaaaa-0000-4000-8000-000000000001",
  officer: "aaaaaaaa-0000-4000-8000-000000000002",
  supplier: "aaaaaaaa-0000-4000-8000-000000000003",
  institution: "aaaaaaaa-0000-4000-8000-000000000004",
  stranger: "aaaaaaaa-0000-4000-8000-000000000005",
  auditor: "aaaaaaaa-0000-4000-8000-000000000006",
};

const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
const rogue = generateKeyPairSync("rsa", { modulusLength: 2048 });
const kid = "synthetic-key";
let idp;
let authority;
const issued = new Map();
const requests = new Map();

function jwt(claims, key = signing.privateKey, header = { alg: "RS256", kid, typ: "JWT" }) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode(header)}.${encode(claims)}`;
  return `${data}.${sign("RSA-SHA256", Buffer.from(data), key).toString("base64url")}`;
}

before(async () => {
  idp = createServer(async (req, res) => {
    const url = new URL(req.url, "http://idp");
    if (url.pathname === `/${tenant}/v2.0/.well-known/openid-configuration`) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        issuer: `${authority}`, authorization_endpoint: `${authority}/authorize`, token_endpoint: `${authority}/token`, jwks_uri: `${authority}/keys`,
      }));
    }
    if (url.pathname === `/${tenant}/v2.0/keys`) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid, use: "sig" }] }));
    }
    if (url.pathname === `/${tenant}/v2.0/token` && req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      const form = new URLSearchParams(body);
      const grant = issued.get(form.get("code"));
      issued.delete(form.get("code"));
      const pkce = grant && createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url") === grant.challenge;
      if (!grant || !pkce || form.get("client_secret") !== "synthetic-client-secret" || form.get("redirect_uri") !== `${publicBaseUrl}/auth/callback`) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_grant" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ id_token: grant.token, token_type: "Bearer" }));
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => idp.listen(0, "127.0.0.1", r));
  authority = `http://127.0.0.1:${idp.address().port}/${tenant}/v2.0`;
});

after(() => new Promise((r) => idp.close(r)));

const entraEnv = () => ({
  AUTH_MODE: "entra", ENTRA_TENANT_ID: tenant, ENTRA_CLIENT_ID: clientId, ENTRA_AUTHORITY: authority,
  ENTRA_CLIENT_SECRET: "synthetic-client-secret", PUBLIC_BASE_URL: publicBaseUrl, ENTRA_BOOTSTRAP_PLATFORM_ADMIN_OID: oid.platform,
});

async function start(extraEnv) {
  const directory = await mkdtemp(join(tmpdir(), "entra-sign-in-"));
  const env = { ...process.env, CASE_DB: join(directory, "cases.sqlite"), PORT: "0", ...extraEnv };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  const child = spawn(process.execPath, [resolve(root, "src/officer-workspace/server.ts")], { env });
  const result = await new Promise((resolveStart) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
      if (stdout.includes("\n")) resolveStart({ started: JSON.parse(stdout.split("\n")[0]) });
    });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("exit", (code) => resolveStart({ exitCode: code, stderr }));
  });
  const base = result.started ? `http://127.0.0.1:${result.started.port}` : undefined;
  return {
    ...result, base, caseDb: env.CASE_DB,
    get: (path, headers = {}) => fetch(base + path, { redirect: "manual", headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: "POST", redirect: "manual", body: new URLSearchParams(body).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: publicBaseUrl, ...headers },
    }),
    async stop() {
      child.kill();
      await new Promise((r) => (child.exitCode === null ? child.on("exit", r) : r()));
      await rm(directory, { recursive: true, force: true });
    },
  };
}

async function startWithInference() {
  const store = await openLocalWorkspace(":memory:", initializeWorkspace);
  const inference = fakeProductInference();
  const server = createOfficerServer(store, inference, { auth: resolveAuthConfig(entraEnv(), false) });
  server.listen(0, "127.0.0.1");
  await new Promise((resolveListen) => server.once("listening", resolveListen));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    inference, store,
    get: (path, headers = {}) => fetch(base + path, { redirect: "manual", headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: "POST", redirect: "manual", body: new URLSearchParams(body).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: publicBaseUrl, ...headers },
    }),
    async stop() {
      server.closeAllConnections();
      await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
      await store.close();
    },
  };
}

async function startWithCasePartitions(createServer = createOfficerServer, withShred = true, inferenceOverrides = {}) {
  const ledger = createMemoryCaseLedger();
  const partitions = {
    repository: (id) => ledger.forCase(id),
    ...(withShred ? { shred: (id, rowIds) => ledger.shred(id, rowIds) } : {}),
  };
  await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "entra-partition-test");
  const store = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
  const casePartitions = casePartitionedCases(partitions);
  await store.run((db) => {
    db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(
      "LEGACY-SHARED-SYNTHETIC", "Unsplit case data", "synthetic-creator", new Date().toISOString());
  });
  for (const [reference, need] of [["PARTITION-A-SYNTHETIC", "Case A private need"], ["PARTITION-B-SYNTHETIC", "Case B private need"]]) {
    assert.equal(await store.run((db) => casePartitions.create(db, reference, "synthetic-creator")), "created");
    await casePartitions.store(store, reference).run((db) => {
      db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, need, "synthetic-creator", new Date().toISOString());
      db.prepare("INSERT INTO versions VALUES (?, ?, 1, 2, ?, NULL, ?)").run(
        `${reference.replace(/-SYNTHETIC$/, "")}-REQ-V1`, reference, "synthetic-creator", new Date().toISOString());
      db.prepare(`INSERT INTO case_measurement_context VALUES (?, NULL, 'synthetic-workflow', NULL, ?,
        'synthetic-buyer-context', NULL, '{}', ?)`)
        .run(reference, `buyer-${reference}`, new Date().toISOString());
      for (const agent of ["requirement-structuring", "audit-transparency"]) {
        db.prepare(`INSERT INTO agent_runs (run_id, case_reference, agent_id, agent_version, model_json, requested_by,
          status, problems_json, input_hash, proposals_json, policy_json, started_at, completed_at, duration_ms, permitted_actions_json)
          VALUES (?, ?, ?, 'synthetic@1', '{}', 'synthetic-creator', 'failed', '[]', 'synthetic-hash', '[]', '[]', ?, ?, 0, '[]')`)
          .run(`${agent}-${reference}`, reference, agent, new Date().toISOString(), new Date().toISOString());
      }
    });
  }
  const inference = fakeProductInference(inferenceOverrides);
  const journal = sqliteCallJournal(":memory:", "entra-partition-test");
  const server = createServer(store, journaledInference(inference, journal), {
    auth: resolveAuthConfig(entraEnv(), false), casePartitions, caseLedgerPartitions: partitions,
  });
  server.listen(0, "127.0.0.1");
  await new Promise((resolveListen) => server.once("listening", resolveListen));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    store, casePartitions, ledger, inference, journal,
    get: (path, headers = {}) => fetch(base + path, { redirect: "manual", headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: "POST", redirect: "manual", body: new URLSearchParams(body).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: publicBaseUrl, ...headers },
    }),
    async stop() {
      server.closeAllConnections();
      await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()));
      await store.close();
      await journal.close();
    },
  };
}

const cookie = (response, name) => response.headers.getSetCookie().find((value) => value.startsWith(`${name}=`))?.split(";")[0];
const SESSION = "__Host-procurement_session";
const TX = "__Host-procurement_auth_tx";

// Drives the authorization-code flow against the fake provider; `shape` lets a test corrupt one property of the token.
async function signIn(server, subject, roles, { amr = ["pwd"], returnTo, shape = (claims) => claims, key, state } = {}) {
  const login = await server.get(`/auth/login${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`);
  assert.equal(login.status, 302);
  const location = new URL(login.headers.get("location"));
  assert.equal(location.searchParams.get("code_challenge_method"), "S256");
  const now = Math.floor(Date.now() / 1000);
  const claims = shape({
    iss: authority, aud: clientId, tid: tenant, oid: subject, sub: `pairwise-${subject}`, iat: now, nbf: now, exp: now + 3600,
    nonce: location.searchParams.get("nonce"), roles, amr, preferred_username: "member@synthetic.example",
  });
  const code = randomBytes(16).toString("base64url");
  issued.set(code, { token: jwt(claims, key), challenge: location.searchParams.get("code_challenge") });
  const callback = await server.get(`/auth/callback?code=${code}&state=${state ?? location.searchParams.get("state")}`,
    { cookie: cookie(login, TX) });
  return { response: callback, session: cookie(callback, SESSION), location: callback.headers.get("location") };
}

test("self flow probes run only against a bound mock listener, never the Entra sign-in listener", async () => {
  const { startSelfFlowProbes, FLOWS } = await import("../../src/monitoring/probe.ts");
  const probing = { HEALTH_PROBE_SELF_FLOWS: "true", SYNTHETIC_ACCESS_KEY: accessKey, DEPLOYMENT_ENVIRONMENT: "test" };
  const unprotected = await start({ ...entraEnv(), ...probing, HARNESS_PORT: undefined });
  try {
    assert.ok(unprotected.started, unprotected.stderr);
    assert.equal(unprotected.started.self_flow_probes, "skipped:no-mock-listener");
  } finally { await unprotected.stop(); }

  const ephemeral = await start({ ...entraEnv(), ...probing, HARNESS_PORT: "0" });
  try {
    assert.ok(ephemeral.started, ephemeral.stderr);
    const harness = `http://127.0.0.1:${ephemeral.started.harness_port}`;
    assert.ok(ephemeral.started.harness_port > 0);
    assert.equal(ephemeral.started.self_flow_probes, harness, "HARNESS_PORT=0 probes the resolved harness port");
    const emitted = [];
    await new Promise((done) => {
      const stop = startSelfFlowProbes({ environment: "test", target: ephemeral.started.self_flow_probes, accessKey, firstDelayMs: 0,
        intervalMs: 60_000, emit: (result) => { emitted.push(result); if (emitted.length === Object.keys(FLOWS).length) { stop(); done(); } } });
    });
    assert.deepEqual(emitted.map((r) => [r.name, r.outcome]), Object.keys(FLOWS).map((f) => [f, "completed"]));
  } finally { await ephemeral.stop(); }
});

test("Entra mode refuses to start without complete, safe configuration", async () => {
  for (const [override, message] of [
    [{ ENTRA_CLIENT_ID: undefined }, /ENTRA_CLIENT_ID/],
    [{ ENTRA_CLIENT_SECRET: undefined }, /credential/],
    [{ PUBLIC_BASE_URL: "http://procurement.example" }, /PUBLIC_BASE_URL/],
    [{ ENTRA_PRIVILEGED_MFA: "off" }, /ENTRA_PRIVILEGED_MFA/],
    [{ AUTH_MODE: "anonymous" }, /AUTH_MODE/],
  ]) {
    const server = await start({ ...entraEnv(), ...override });
    await server.stop();
    assert.equal(server.started, undefined, JSON.stringify(override));
    assert.match(server.stderr, message);
  }
  const production = await start({ NODE_ENV: "production" });
  await production.stop();
  assert.equal(production.started, undefined);
  assert.match(production.stderr, /AUTH_MODE must be entra/);
  const productionEntra = await start({ ...entraEnv(), NODE_ENV: "production" });
  await productionEntra.stop();
  assert.equal(productionEntra.started, undefined);
  assert.match(productionEntra.stderr, /Refusing production/);
});

test("Entra case-ledger startup is refused until all shared integrations are isolated", async () => {
  const server = await start({
    ...entraEnv(), WORKSPACE_STORAGE: "azure-sql-case-ledger",
    AZURE_SQL_SERVER: undefined, AZURE_SQL_DATABASE: undefined, AZURE_CLIENT_ID: undefined,
  });
  try {
    assert.equal(server.started, undefined);
    assert.match(server.stderr, /Entra case-ledger HTTP integration is incomplete/);
    assert.equal(existsSync(server.caseDb), false, "refusal must precede local database creation");
  } finally { await server.stop(); }
});

test("deployed Entra mode refuses client secrets and keeps the harness behind the access key", async () => {
  const deployed = {
    SYNTHETIC_PRIVATE_DEPLOYMENT: "internal-container-apps", SYNTHETIC_ONLY: "true", REAL_RIA_CONNECTION: "false",
    SYNTHETIC_ACCESS_KEY: accessKey, DEPLOYMENT_ENVIRONMENT: "test", AGENT_VERSION: "DEPLOY-001-AGENT-V1",
    RELEASE_IMAGE: "crsynthetic.azurecr.io/procurement/officer-workspace@sha256:" + "a".repeat(64),
    AUTH_MODE: "entra", ENTRA_TENANT_ID: tenant, ENTRA_CLIENT_ID: clientId, PUBLIC_BASE_URL: "https://procurement.synthetic.example",
    // Deployed workloads refuse to start without telemetry; this endpoint is unroutable, so nothing is exported.
    APPLICATIONINSIGHTS_CONNECTION_STRING: "InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:9/",
    AZURE_CLIENT_ID: "99999999-2222-4333-8444-555555555555", APPLICATIONINSIGHTS_STATSBEAT_DISABLED: "true",
  };
  const withSecret = await start({ ...deployed, ENTRA_CLIENT_SECRET: "synthetic-client-secret" });
  await withSecret.stop();
  assert.equal(withSecret.started, undefined);
  assert.match(withSecret.stderr, /managed identity assertion/);

  const server = await start({ ...deployed, ENTRA_CLIENT_ASSERTION_MI_CLIENT_ID: "99999999-2222-4333-8444-555555555555", HARNESS_PORT: "0" });
  try {
    assert.equal(server.started.auth, "entra");
    const health = await server.get("/healthz");
    assert.equal(health.status, 200, "the Front Door health probe stays unauthenticated");
    assert.deepEqual(await health.json(), { status: "ok", synthetic_only: true });
    const home = await server.get("/");
    assert.equal(home.status, 200, "people reach the sign-in page without the synthetic access key");
    assert.match(await home.text(), /Sign in with Microsoft/);
    assert.equal((await server.get("/deployment/release")).status, 401);
    assert.equal((await server.get("/login?identity=officer-case-001", { "x-synthetic-access-key": accessKey })).status, 404);
    await assert.rejects(server.get("/gateway/v1/cases/tender-amber-17", {
      "x-synthetic-access-key": accessKey, authorization: "Bearer agent-amber-pine-01",
    }));
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    assert.equal((await fetch(`${harness}/login?identity=officer-case-001`, { redirect: "manual" })).status, 401);
    const fixture = await fetch(`${harness}/login?identity=officer-case-001`, { redirect: "manual", headers: { "x-synthetic-access-key": accessKey } });
    assert.equal(fixture.status, 303, "the journeys and campaign keep fixture identities on the keyed harness listener");
  } finally {
    await server.stop();
  }
});

test("Entra accounts receive new non-fixture principals rather than binding fixture identities", async () => {
  const server = await start(entraEnv());
  try {
    assert.ok(server.started, server.stderr);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.equal(admin.response.status, 303);
    const asAdmin = { cookie: admin.session };

    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, principal: "officer-case-001",
    }, asAdmin)).status, 400);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);

    const accounts = await (await server.get("/admin/accounts", asAdmin)).text();
    assert.match(accounts, new RegExp(`<td>${oid.platform}</td><td>person-[0-9a-f-]{36}</td><td>Platform\\.Administrator</td>`));
    assert.match(accounts, new RegExp(`<td>${oid.officer}</td><td>person-[0-9a-f-]{36}</td><td>Procurement\\.Officer</td>`));
    assert.doesNotMatch(accounts, /<td>officer-case-001<\/td>/);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal(officer.response.status, 303);
    const workspace = await server.get("/workspace", { cookie: officer.session });
    assert.equal(workspace.status, 200);
    assert.doesNotMatch(await workspace.text(), /login\?identity=/);
  } finally {
    await server.stop();
  }
});

test("legacy fixture bindings and sessions are disabled until explicitly reprovisioned", async () => {
  const directory = await mkdtemp(join(tmpdir(), "legacy-entra-"));
  const database = join(directory, "cases.sqlite");
  const db = new DatabaseSync(database);
  const oldSession = "legacy-officer-session";
  const now = new Date().toISOString();
  db.exec(`
    CREATE TABLE auth_accounts (
      oid TEXT PRIMARY KEY, principal TEXT NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      first_sign_in_at TEXT, last_sign_in_at TEXT
    );
    CREATE TABLE auth_sessions (
      id_hash TEXT PRIMARY KEY, oid TEXT NOT NULL, principal TEXT NOT NULL, role TEXT NOT NULL,
      mfa INTEGER NOT NULL, created_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT
    );
  `);
  db.prepare("INSERT INTO auth_accounts VALUES (?, ?, ?, 'active', 'legacy', ?, ?, NULL, NULL)")
    .run(oid.platform, "platform-admin-001", "Platform.Administrator", now, now);
  db.prepare("INSERT INTO auth_accounts VALUES (?, ?, ?, 'active', 'legacy', ?, ?, NULL, NULL)")
    .run(oid.officer, "officer-case-001", "Procurement.Officer", now, now);
  db.prepare("INSERT INTO auth_sessions VALUES (?, ?, ?, ?, 0, ?, ?, ?, NULL)")
    .run(createHash("sha256").update(oldSession).digest("hex"), oid.officer, "officer-case-001", "Procurement.Officer",
      now, now, new Date(Date.now() + 3600000).toISOString());
  db.close();

  const server = await start({ ...entraEnv(), CASE_DB: database });
  try {
    assert.ok(server.started, server.stderr);
    assert.equal((await server.get("/cases", { cookie: `${SESSION}=${oldSession}` })).status, 303);
    assert.equal((await signIn(server, oid.officer, ["Procurement.Officer"])).response.status, 403);
    assert.equal((await signIn(server, oid.platform, ["Platform.Administrator"])).response.status, 403);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.equal(admin.response.status, 303);
    const asAdmin = { cookie: admin.session };
    const accounts = await (await server.get("/admin/accounts", asAdmin)).text();
    assert.match(accounts, new RegExp(`<td>${oid.officer}</td><td>officer-case-001</td><td>Procurement\\.Officer</td>\\s*<td>disabled</td>`));
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/enable`, {}, asAdmin)).status, 409);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await signIn(server, oid.officer, ["Procurement.Officer"])).response.status, 303);
    assert.equal((await server.get("/cases", { cookie: `${SESSION}=${oldSession}` })).status, 303);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("officer case assignments restrict access and take effect immediately when revoked", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    assert.ok(server.started, server.stderr);
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    for (const [reference, need] of [["CASE-A-SYNTHETIC", "Case A notebooks"], ["CASE-B-SYNTHETIC", "Case B canary"]]) {
      const created = await fetch(`${harness}/cases`, {
        method: "POST", redirect: "manual",
        headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reference, need, quantity: "2" }),
      });
      assert.equal(created.status, 303);
    }

    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.get("/cases/CASE-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post(assignment, { case: "CASE-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.platform}/case-assignments`, {
      case: "CASE-A-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 403);
    const list = await (await server.get("/cases", asOfficer)).text();
    assert.match(list, /CASE-A-SYNTHETIC/);
    assert.doesNotMatch(list, /CASE-B-SYNTHETIC/);
    assert.equal((await server.get("/cases/CASE-A-SYNTHETIC", asOfficer)).status, 200);
    assert.equal((await server.get("/workspace/officer/CASE-A-SYNTHETIC", asOfficer)).status, 200);
    assert.equal((await server.get("/cases/CASE-B-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post("/cases/CASE-B-SYNTHETIC/edit", {
      version: "CASE-B-SYNTHETIC-REQ-V1", quantity: "3",
    }, asOfficer)).status, 403);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/edit", {
      version: "CASE-A-SYNTHETIC-REQ-V1", quantity: "3",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/approve", {
      version: "CASE-A-SYNTHETIC-REQ-V2",
    }, asOfficer)).status, 303);
    assert.equal((await server.post(assignment, { case: "CASE-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/CASE-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/approve", {
      version: "CASE-A-SYNTHETIC-REQ-V2",
    }, asOfficer)).status, 403);
  } finally {
    await server.stop();
  }
});

test("Entra case requests use their assigned ledger partition and stop after revocation", async () => {
  const server = await startWithCasePartitions();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "PARTITION-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    assert.equal((await server.post(assignment, { case: "LEGACY-SHARED-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };

    assert.equal((await server.get("/cases/LEGACY-SHARED-SYNTHETIC", asOfficer)).status, 409);
    assert.equal((await server.get("/workspace/officer", asOfficer)).status, 409);
    assert.equal((await server.post(assignment, { case: "LEGACY-SHARED-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    const queue = await server.get("/workspace/officer", { ...asOfficer, cookie: `${officer.session}; workspace_locale=en` });
    assert.equal(queue.status, 200);
    const queuePage = await queue.text();
    assert.match(queuePage, /Shared decision queue/);
    assert.equal((queuePage.match(/\/workspace\/officer\/PARTITION-A-SYNTHETIC/g) ?? []).length, 2);
    assert.doesNotMatch(queuePage, /PARTITION-B-SYNTHETIC|LEGACY-SHARED-SYNTHETIC/);
    assert.equal((await server.get("/workspace/officer", asAdmin)).status, 403);
    assert.equal((await server.post(assignment, { case: "PARTITION-B-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const bothCases = await (await server.get("/workspace/officer", asOfficer)).text();
    assert.match(bothCases, /PARTITION-A-SYNTHETIC/);
    assert.match(bothCases, /PARTITION-B-SYNTHETIC/);
    assert.equal((await server.post(assignment, { case: "PARTITION-B-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.post("/cases", {
      reference: "NEW-PARTITION-SYNTHETIC", need: "Must not enter shared", quantity: "1", draft_mode: "model",
    }, asOfficer)).status, 409);
    assert.equal(await server.store.run((db) =>
      db.prepare("SELECT 1 FROM cases WHERE reference = ?").get("NEW-PARTITION-SYNTHETIC")), undefined);
    const assigned = await server.get("/cases/PARTITION-A-SYNTHETIC", asOfficer);
    assert.equal(assigned.status, 200);
    assert.match(await assigned.text(), /Case A private need/);
    const workspace = await server.get("/workspace/officer/PARTITION-A-SYNTHETIC", asOfficer);
    assert.equal(workspace.status, 200);
    assert.match(await workspace.text(), /Case A private need/);
    await server.store.run((db) => db.prepare(
      "INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)",
    ).run("PARTITION-A-SYNTHETIC", new Date().toISOString()));
    const requirementsAgent = await server.get("/cases/PARTITION-A-SYNTHETIC/requirements-agent", asOfficer);
    assert.equal(requirementsAgent.status, 200);
    const requirementPage = await requirementsAgent.text();
    assert.match(requirementPage, /requirement-structuring-PARTITION-A-SYNTHETIC/);
    assert.doesNotMatch(requirementPage, /requirement-structuring-PARTITION-B-SYNTHETIC/);
    assert.match(requirementPage, /Request model-driven proposal/);
    assert.equal((await server.get("/cases/PARTITION-B-SYNTHETIC/requirements-agent", asOfficer)).status, 403);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/requirements-agent/propose", {
      context: "missing",
    }, asOfficer)).status, 303);
    assert.equal(server.inference.calls.length, 1);
    const auditAgent = await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asOfficer);
    assert.equal(auditAgent.status, 200);
    const auditAgentData = await auditAgent.json();
    assert.equal(auditAgentData.scope, "PARTITION-A-SYNTHETIC");
    assert.deepEqual(auditAgentData.runs.map((run) => run.runId), ["audit-transparency-PARTITION-A-SYNTHETIC"]);
    assert.equal((await server.get("/cases/PARTITION-B-SYNTHETIC/audit-agent", asOfficer)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asAdmin)).status, 403);
    const auditProposal = await server.post("/cases/PARTITION-A-SYNTHETIC/audit-agent", {}, asOfficer);
    assert.equal(auditProposal.status, 201);
    assert.equal((await auditProposal.json()).status, "proposed");
    const context = await server.get("/measurement/cases/PARTITION-A-SYNTHETIC/context", asOfficer);
    assert.equal(context.status, 200);
    const contextData = await context.json();
    assert.equal(contextData.case, "PARTITION-A-SYNTHETIC");
    assert.equal(contextData.buyerOrganisation, "buyer-PARTITION-A-SYNTHETIC");
    assert.equal((await server.get("/measurement/cases/PARTITION-B-SYNTHETIC/context", asOfficer)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-B-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.get("/audit/cases/PARTITION-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post("/cases/PARTITION-B-SYNTHETIC/edit", {
      version: "PARTITION-B-REQ-V1", quantity: "7",
    }, asOfficer)).status, 403);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/edit", {
      version: "PARTITION-A-REQ-V1", quantity: "3",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/approve", {
      version: "PARTITION-A-REQ-V2",
    }, asOfficer)).status, 303);
    const updated = await server.get("/workspace/officer/PARTITION-A-SYNTHETIC", asOfficer);
    assert.match(await updated.text(), /PARTITION-A-REQ-V2/);
    const approvedQueue = await (await server.get("/workspace/officer", asOfficer)).text();
    assert.equal((approvedQueue.match(/\/workspace\/officer\/PARTITION-A-SYNTHETIC/g) ?? []).length, 1);

    assert.equal((await server.post("/admin/accounts", {
      oid: oid.auditor, role: "Procurement.Auditor", organisation: "org-audit",
    }, asAdmin)).status, 303);
    const auditAssignment = `/admin/accounts/${oid.auditor}/case-assignments`;
    assert.equal((await server.post(auditAssignment, { case: "PARTITION-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asAuditor = { cookie: auditor.session };
    assert.equal((await server.get("/workspace/officer", asAuditor)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/requirements-agent", asAuditor)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asAuditor)).status, 200);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/audit-agent", {}, asAuditor)).status, 403);
    assert.equal((await server.get("/measurement/cases/PARTITION-A-SYNTHETIC/context", asAuditor)).status, 403);
    const audit = await server.get("/audit/cases/PARTITION-A-SYNTHETIC", asAuditor);
    assert.equal(audit.status, 200);
    const auditEvidence = await audit.json();
    assert.equal(auditEvidence.case.creation.need, "Case A private need");
    assert.equal(auditEvidence.case.agent_assignment.mode, "assisted");
    assert.equal((await server.get("/audit/cases/PARTITION-B-SYNTHETIC", asAuditor)).status, 403);
    for (const action of ["edit", "validate", "publish"]) {
      assert.equal((await server.post(`/cases/PARTITION-A-SYNTHETIC/notice/${action}`, {
        version: "0", title: "Not authorised",
      }, asAuditor)).status, 403, action);
      assert.equal((await server.post(`/cases/PARTITION-B-SYNTHETIC/notice/${action}`, {
        version: "0", title: "Cross-case",
      }, asOfficer)).status, 403, action);
    }
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/notice/edit", {
      version: "0", title: "Synthetic partition notice", context: "missing",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/notice/validate", {
      version: "1",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/notice/publish", {
      version: "1",
    }, asOfficer)).status, 409);
    assert.equal((await server.post(auditAssignment, { case: "PARTITION-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/audit/cases/PARTITION-A-SYNTHETIC", asAuditor)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asAuditor)).status, 403);

    await server.store.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = ? WHERE case_reference = ?")
      .run(JSON.stringify(["unassigned_case_records"]), "PARTITION-A-SYNTHETIC"));
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC", asOfficer)).status, 409);
    assert.equal((await server.get("/workspace/officer", asOfficer)).status, 409);
    await server.store.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = '[]' WHERE case_reference = ?")
      .run("PARTITION-A-SYNTHETIC"));

    assert.equal((await server.post(assignment, { case: "PARTITION-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.get("/workspace/officer/PARTITION-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/requirements-agent", asOfficer)).status, 403);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asOfficer)).status, 403);
    assert.equal((await server.get("/measurement/cases/PARTITION-A-SYNTHETIC/context", asOfficer)).status, 403);
    const revokedQueue = await server.get("/workspace/officer", asOfficer);
    assert.equal(revokedQueue.status, 200);
    assert.doesNotMatch(await revokedQueue.text(), /PARTITION-A-SYNTHETIC|PARTITION-B-SYNTHETIC/);
    assert.equal((await server.post("/cases/PARTITION-A-SYNTHETIC/edit", {
      version: "PARTITION-A-REQ-V2", quantity: "4",
    }, asOfficer)).status, 403);
    for (const action of ["edit", "validate", "publish"]) {
      assert.equal((await server.post(`/cases/PARTITION-A-SYNTHETIC/notice/${action}`, {
        version: "1", title: "Revoked",
      }, asOfficer)).status, 403, action);
    }
    assert.equal((await server.post(assignment, { case: "PARTITION-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    assert.equal(await server.store.run((db) => server.casePartitions.release(db, "PARTITION-A-SYNTHETIC")), true);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC", asOfficer)).status, 409);
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC/audit-agent", asOfficer)).status, 409);
    assert.equal((await server.get("/workspace/officer", asOfficer)).status, 409);
  } finally {
    await server.stop();
  }
});

test("Entra officers create a manual case in its own partition before receiving a grant", async () => {
  const server = await startWithCasePartitions();
  const reference = "CREATED-PARTITION-SYNTHETIC";
  const data = {
    reference, need: "Private synthetic stationery", quantity: "3", agent_mode: "off",
    assignment_reason: "Manual synthetic procurement", draft_mode: "model",
  };
  try {
    await server.store.run((db) => requireCasePartitions(db, "synthetic-operator"));
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session };
    const creationPage = await (await server.get("/cases", asOfficer)).text();
    assert.match(creationPage, /name="agent_mode" value="off"/);
    assert.doesNotMatch(creationPage, /<option value="randomised">/);
    assert.equal((await server.post("/cases", data, { cookie: staff.session })).status, 403);
    const invalid = { ...data, reference: "INVALID-CONTEXT-SYNTHETIC",
      procedure_type: "open-procedure", competition_method: "direct" };
    assert.equal((await server.post("/cases", invalid, asOfficer)).status, 400);
    assert.equal(await server.store.run((db) => db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(invalid.reference)), undefined);
    for (const agentMode of ["assisted", "randomised"]) {
      const blocked = { ...data, reference: `BLOCKED-${agentMode.toUpperCase()}-SYNTHETIC`, agent_mode: agentMode };
      assert.equal((await server.post("/cases", blocked, asOfficer)).status, 409);
      assert.equal(await server.store.run((db) => db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(blocked.reference)), undefined);
    }
    const linked = { ...data, reference: "LINKED-WORKFLOW-SYNTHETIC" };
    await server.store.run((db) => db.prepare("INSERT INTO case_workflow_links VALUES (?, ?, 'Synthetic', 'officer', ?)")
      .run(linked.reference, "PARTITION-B-SYNTHETIC", new Date().toISOString()));
    assert.equal((await server.post("/cases", linked, asOfficer)).status, 409);
    assert.equal(await server.store.run((db) => db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(linked.reference)), undefined);
    const created = await server.post("/cases", data, asOfficer);
    assert.equal(created.status, 303);
    assert.equal(created.headers.get("location"), "/cases?assignment=pending");
    const shared = await server.store.run((db) => ({
      item: db.prepare("SELECT need FROM cases WHERE reference = ?").get(reference),
      owner: db.prepare("SELECT organisation FROM auth_case_owners WHERE case_reference = ?").get(reference),
      assignment: db.prepare("SELECT mode, reason FROM case_agent_assignments WHERE case_reference = ?").get(reference),
      versions: db.prepare("SELECT COUNT(*) AS n FROM versions WHERE case_reference = ?").get(reference).n,
      context: db.prepare("SELECT COUNT(*) AS n FROM case_measurement_context WHERE case_reference = ?").get(reference).n,
    }));
    assert.equal(shared.item.need, CASE_PARTITION_STUB);
    assert.equal(shared.owner.organisation, "org-north");
    assert.equal(shared.assignment?.mode, "off");
    assert.equal(shared.assignment?.reason, "Manual synthetic procurement");
    assert.equal(shared.versions, 0);
    assert.equal(shared.context, 0);
    assert.equal(await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM case_agent_assignments WHERE case_reference = ?").get(reference).n), 0);
    assert.equal((await server.get(`/cases/${reference}`, asOfficer)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const page = await server.get(`/cases/${reference}`, asOfficer);
    assert.equal(page.status, 200);
    const casePage = await page.text();
    assert.match(casePage, /Private synthetic stationery/);
    assert.match(casePage, /Agents off; requirements are prepared by the officer/);
    assert.equal((await server.post("/cases", data, asOfficer)).status, 409);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.get(`/cases/${reference}`, asOfficer)).status, 403);
  } finally { await server.stop(); }
});

test("Entra case creation recovers a lost map commit without adopting different content", async () => {
  const server = await startWithCasePartitions();
  const reference = "RETRY-CREATION-SYNTHETIC";
  const data = {
    reference, need: "Original synthetic need", quantity: "3", agent_mode: "off",
    assignment_reason: "Manual synthetic procurement", draft_mode: "model", context: "fixture",
  };
  try {
    const originalCreate = server.casePartitions.create;
    let loseFirstMap = true;
    server.casePartitions.create = async (...args) => {
      const result = await originalCreate(...args);
      if (loseFirstMap && args[1] === reference && result === "created") {
        loseFirstMap = false;
        throw new Error("synthetic lost map commit");
      }
      return result;
    };
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const subject of [oid.officer, oid.stranger]) {
      assert.equal((await server.post("/admin/accounts", {
        oid: subject, role: "Procurement.Officer", organisation: "org-north",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const other = await signIn(server, oid.stranger, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    assert.equal((await server.post("/cases", data, asOfficer)).status, 500);
    assert.equal(await server.store.run((db) => db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)), undefined);
    assert.equal((await server.post("/cases", { ...data, need: "Different synthetic need" }, asOfficer)).status, 409);
    assert.equal((await server.post("/cases", data, { cookie: other.session })).status, 409);
    assert.equal(await server.store.run((db) => db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)), undefined);
    await server.store.run((db) => {
      const { principal } = db.prepare("SELECT principal FROM auth_accounts WHERE oid = ?").get(oid.officer);
      db.prepare(`INSERT INTO buyer_profiles (actor, organisation, buyer_type, source, method, recorded_at)
        VALUES (?, 'org-north', 'local-authority', 'synthetic', 'test-change', ?)`).run(principal, new Date().toISOString());
    });
    assert.equal((await server.post("/cases", data, asOfficer)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const page = await server.get(`/cases/${reference}`, asOfficer);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Original synthetic need/);
    const context = await (await server.get(`/measurement/cases/${reference}/context`, asOfficer)).json();
    assert.equal(context.buyerOrganisation, "SYNTHETIC-BUYER-0001");
    assert.equal(context.provenance.buyerContext.source, "notice-context:synthetic-ee-open-supplies@1");
    assert.doesNotMatch(await server.store.run((db) =>
      JSON.stringify(db.prepare("SELECT * FROM cases WHERE reference = ?").get(reference))), /Original synthetic need/);
  } finally { await server.stop(); }
});

test("Entra partitioned limits require current case and supplier authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    for (const id of [reference, other]) {
      await server.casePartitions.store(server.store, id).run((db) =>
        db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(id, "policy-limits-v3"));
    }
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run(reference, "org-amber-pine"));
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session }, asAuditor = { cookie: auditor.session }, asSupplier = { cookie: supplier.session };
    const officerRoutes = [
      ["GET", "/limits/{case}", undefined, 200],
      ["GET", "/cases/{case}/limits", undefined, 200],
      ["POST", "/limits/{case}/publish", {
        policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
      }, 201],
      ["POST", "/limits/{case}/actions", {
        action: "record-value-commitment", value_eur: "80000", case_limits_version: "case-limits-v1",
      }, 200],
      ["POST", "/limits/{case}/amendments", {
        policy_version: "policy-limits-v3", maximum_total_value_eur: "80000", maximum_negotiation_adjustment_eur: "10000",
        case_limits_version: "case-limits-v1", reason: "Synthetic narrowing",
      }, 201],
    ];
    const request = (id, [method, pattern, body], headers) => {
      const path = pattern.replaceAll("{case}", id);
      return method === "GET" ? server.get(path, headers) : server.post(path, body, headers);
    };
    for (const route of officerRoutes) {
      assert.equal((await request(other, route, asOfficer)).status, 403, route[1]);
      assert.equal((await request(reference, route, asSupplier)).status, 403, route[1]);
      assert.equal((await request(reference, route, asOfficer)).status, route[3], route[1]);
    }
    const auditRoute = ["GET", "/audit/cases/{case}"];
    assert.equal((await request(reference, auditRoute, asAuditor)).status, 200);
    assert.equal((await request(other, auditRoute, asAuditor)).status, 403);
    assert.equal((await request(reference, auditRoute, asOfficer)).status, 403);
    const supplierRoutes = [["GET", "/supplier/cases/{case}"], ["GET", "/supplier/limits/{case}"]];
    for (const route of supplierRoutes) {
      const response = await request(reference, route, asSupplier);
      assert.equal(response.status, 200, route[1]);
      assert.doesNotMatch(await response.text(), /maximum_negotiation_adjustment|10000/);
      assert.equal((await request(other, route, asSupplier)).status, 403, route[1]);
      assert.equal((await request(reference, route, asOfficer)).status, 403, route[1]);
    }
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, "org-amber-pine"));
    for (const route of supplierRoutes) assert.equal((await request(reference, route, asSupplier)).status, 403, route[1]);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run(reference, "org-amber-pine"));
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const route of officerRoutes) assert.equal((await request(reference, route, asOfficer)).status, 403, route[1]);
    assert.equal((await request(reference, auditRoute, asAuditor)).status, 403);
    for (const route of supplierRoutes) assert.equal((await request(reference, route, asSupplier)).status, 403, route[1]);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM case_limit_versions WHERE case_reference = ?")
      .get(reference).n), 0);
    assert.equal(await server.casePartitions.store(server.store, other).run((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM case_limit_versions WHERE case_reference = ?").get(other).n), 0);
  } finally { await server.stop(); }
});

test("Entra reviewers read only assigned partitioned limits until revoked", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  try {
    await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(reference, "policy-limits-v3"));
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const asOfficer = { cookie: officer.session }, asReviewer = { cookie: reviewer.session };
    assert.equal((await server.post(`/limits/${reference}/publish`, {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 201);
    const path = `/officer/cases/${reference}/limits-review`;
    const response = await server.get(path, asReviewer);
    assert.equal(response.status, 200);
    const evidence = await response.json();
    assert.equal(evidence.case_id, reference);
    assert.equal(evidence.case_limits.version, "case-limits-v1");
    assert.equal(evidence.read_only, true);
    assert.equal((await server.get("/officer/cases/PARTITION-B-SYNTHETIC/limits-review", asReviewer)).status, 403);
    assert.equal((await server.get(path, asOfficer)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.get(path, asReviewer)).status, 403);
  } finally { await server.stop(); }
});

test("assigned Entra officers raise partitioned escalations with attributable roles", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asReviewer = { cookie: reviewer.session }, asAuditor = { cookie: auditor.session };
    const request = { reason: "Synthetic eligibility uncertainty", kind: "mandatory-eligibility" };
    assert.equal((await server.post(`/cases/${other}/escalations`, request, asOfficer)).status, 403);
    assert.equal((await server.post(`/cases/${reference}/escalations`, request, asReviewer)).status, 403);
    assert.equal((await server.post(`/cases/${reference}/escalations`, request, asOfficer)).status, 303);
    const evidence = await server.get(`/audit/cases/${reference}`, asAuditor);
    assert.equal(evidence.status, 200);
    const [escalation] = (await evidence.json()).escalations;
    assert.equal(escalation.raised_role, "procurement-officer");
    assert.equal(escalation.history[0].actor_role, "procurement-officer");
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/cases/${reference}/escalations`, request, asOfficer)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned reviewer queue includes only current case assignments", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: other, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const asOfficer = { cookie: officer.session }, asReviewer = { cookie: reviewer.session };
    for (const [id, reason] of [[reference, "Case A escalation"], [other, "Case B secret"]]) {
      assert.equal((await server.post(`/cases/${id}/escalations`, { reason, kind: "manual" }, asOfficer)).status, 303);
    }
    assert.equal((await server.get("/escalations", asOfficer)).status, 403);
    const response = await server.get("/escalations", asReviewer);
    assert.equal(response.status, 200);
    const queue = await response.text();
    assert.match(queue, /PARTITION-A-SYNTHETIC-ESC-1/);
    assert.match(queue, /href="\/cases\/PARTITION-A-SYNTHETIC"/);
    assert.doesNotMatch(queue, /PARTITION-B-SYNTHETIC|Case B secret/);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "LEGACY-SHARED-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 303);
    assert.equal((await server.get("/escalations", asReviewer)).status, 409);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "LEGACY-SHARED-SYNTHETIC", action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    const after = await server.get("/escalations", asReviewer);
    assert.equal(after.status, 200);
    assert.doesNotMatch(await after.text(), /PARTITION-A-SYNTHETIC/);
  } finally { await server.stop(); }
});

test("partitioned escalation actions enforce case roles and record reviewer authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  const action = `/escalations/${reference}-ESC-1`;
  const otherAction = `/escalations/${other}-ESC-1`;
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: other, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asReviewer = { cookie: reviewer.session }, asAuditor = { cookie: auditor.session };
    assert.equal((await server.post(`/cases/${reference}/escalations`, {
      reason: "Synthetic eligibility uncertainty", kind: "mandatory-eligibility",
    }, asOfficer)).status, 303);
    assert.equal((await server.post(`/cases/${other}/escalations`, {
      reason: "Other case secret", kind: "manual",
    }, asOfficer)).status, 303);
    const detail = await server.get(`/cases/${reference}`, asReviewer);
    assert.equal(detail.status, 200);
    assert.match(await detail.text(), new RegExp(`${reference}-ESC-1/review`));
    for (const operation of ["review", "awaiting-information", "decision"]) {
      assert.equal((await server.post(`${otherAction}/${operation}`, {}, asReviewer)).status, 403, operation);
      assert.equal((await server.post(`${action}/${operation}`, {}, asOfficer)).status, 403, operation);
    }
    assert.equal((await server.post(`/cases/${reference}/steps/eligibility-review/complete`, {}, asOfficer)).status, 409);
    assert.equal((await server.post(`/cases/${reference}/steps/administrative-check/complete`, {}, asOfficer)).status, 303);
    assert.equal((await server.post(`${action}/review`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/awaiting-information`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/review`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "proceed", rationale: "Cannot waive this guardrail",
    }, asReviewer)).status, 409);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "transfer", rationale: "Need a senior reviewer", target_role: "senior-procurement-reviewer",
    }, asReviewer)).status, 403);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "return", rationale: "Provide missing evidence", named_recipient: "case officer",
      specified_action: "Request evidence",
    }, asReviewer)).status, 303);
    const evidence = await server.get(`/audit/cases/${reference}`, asAuditor);
    assert.equal(evidence.status, 200);
    const [escalation] = (await evidence.json()).escalations;
    assert.equal(escalation.decision_record.actor_role, "procurement-reviewer");
    assert.equal(escalation.decision_record.authority_current_and_sufficient, true);
    assert.equal(escalation.decision_record.typed_outcome, "return");
    assert.ok(escalation.history.filter((event) => event.event_type === "state-changed")
      .every((event) => event.actor_role === "procurement-reviewer"));
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const operation of ["review", "awaiting-information", "decision"]) {
      assert.equal((await server.post(`${action}/${operation}`, {}, asReviewer)).status, 403, operation);
    }
    assert.equal((await server.post(`/cases/${reference}/steps/administrative-check/complete`, {}, asOfficer)).status, 403);
    assert.equal((await server.get(`/audit/cases/${reference}`, asAuditor)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned policy escalations attribute blocked officer actions to the officer role", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  try {
    await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(reference, "policy-limits-v3"));
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    assert.equal((await server.post(`/limits/${reference}/publish`, {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "100001", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 409);
    assert.equal((await server.post(`/cases/${reference}/clarifications`, {
      question_id: "missing-question", clarification: "Unapproved disclosure", case_limits_version: "case-limits-v1",
    }, asOfficer)).status, 409);
    const page = await server.get(`/cases/${reference}`, asOfficer);
    assert.equal(page.status, 200);
    const history = await page.text();
    assert.equal((history.match(/policy-action-blocked\s+—\s+procurement-officer/g) ?? []).length, 2);
  } finally { await server.stop(); }
});

test("partitioned negotiation procedure follows the officer's current case assignment", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    const procedure = {
      procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCUMENTS",
      negotiation_conditions: "Negotiation covers the delivery adjustment for eligible suppliers.",
      rule_context: JSON.stringify(deliveryRuleContext),
    };
    for (const suffix of [`/cases/${reference}/negotiation`, `/negotiation/${reference}`]) {
      assert.equal((await server.get(suffix, asStaff)).status, 403);
      assert.equal((await server.get(suffix, asOfficer)).status, 200);
    }
    assert.equal((await server.post(`/negotiation/${other}/procedure`, procedure, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, procedure, asStaff)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, procedure, asOfficer)).status, 201);
    const evidence = await server.get(`/negotiation/${reference}`, asOfficer);
    assert.equal((await evidence.json()).procedure.documents_reference, "SYN-DOCUMENTS");
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.get(`/cases/${reference}/negotiation`, asOfficer)).status, 403);
    assert.equal((await server.get(`/negotiation/${reference}`, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, procedure, asOfficer)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned negotiation positions use the current shared supplier membership", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => {
      for (const organisation of ["org-amber-pine", "org-other"]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation);
      }
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session }, asSupplier = { cookie: supplier.session };
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, {
      procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCUMENTS",
      negotiation_conditions: "Negotiation covers the delivery adjustment for eligible suppliers.",
      rule_context: JSON.stringify(deliveryRuleContext),
    }, asOfficer)).status, 201);
    const term = "delivery-adjustment-units";
    const envelope = {
      policy_version: negotiationRules.version, case_version: "CASE-001", term,
      baseline: "100", minimum: "100", maximum: "110",
    };
    assert.equal((await server.post(`/negotiation/${other}/envelope`, envelope, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/envelope`, envelope, asSupplier)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/envelope`, envelope, asOfficer)).status, 201);
    const position = { term, value: "105", case_version: "CASE-001" };
    assert.equal((await server.post(`/negotiation/${other}/positions`, position, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/positions`, position, asSupplier)).status, 403);
    const sent = await server.post(`/negotiation/${reference}/positions`, position, asOfficer);
    assert.equal(sent.status, 201);
    assert.deepEqual((await sent.json()).recipients, ["org-amber-pine", "org-other"]);
    for (const resource of ["negotiation", "correspondence"]) {
      const response = await server.get(`/supplier/cases/${reference}/${resource}`, asSupplier);
      assert.equal(response.status, 200);
      const body = await response.text();
      assert.match(body, /105 units/);
      assert.doesNotMatch(body, /maximum|org-other/);
      assert.equal((await server.get(`/supplier/cases/${other}/${resource}`, asSupplier)).status, 403);
      assert.equal((await server.get(`/supplier/cases/${reference}/${resource}`, asOfficer)).status, 403);
    }
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, "org-amber-pine"));
    assert.equal((await server.get(`/supplier/cases/${reference}/negotiation`, asSupplier)).status, 403);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run(reference, "org-amber-pine"));
    for (const subject of [oid.officer, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/negotiation/${reference}/positions`, position, asOfficer)).status, 403);
    assert.equal((await server.get(`/supplier/cases/${reference}/correspondence`, asSupplier)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned negotiation audit and remaining manual actions stay case-scoped", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run(reference, "org-amber-pine"));
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.auditor, "Procurement.Auditor"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asAuditor = { cookie: auditor.session };
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, {
      procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCUMENTS",
      negotiation_conditions: "Negotiation covers the delivery adjustment for eligible suppliers.",
      rule_context: JSON.stringify(deliveryRuleContext),
    }, asOfficer)).status, 201);
    await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("UPDATE negotiation_case_facts SET rule_context_json = NULL WHERE case_reference = ?").run(reference));
    const context = { rule_context: JSON.stringify(deliveryRuleContext) };
    assert.equal((await server.post(`/negotiation/${other}/context`, context, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/context`, context, asAuditor)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/context`, context, asOfficer)).status, 201);
    const term = "delivery-adjustment-units";
    assert.equal((await server.post(`/negotiation/${reference}/envelope`, {
      policy_version: negotiationRules.version, case_version: "CASE-001", term,
      baseline: "100", minimum: "100", maximum: "110",
    }, asOfficer)).status, 201);
    const blocked = await server.post(`/negotiation/${reference}/positions`, {
      term, value: "111", case_version: "CASE-001",
    }, asOfficer);
    assert.equal(blocked.status, 409);
    const casePage = await server.get(`/cases/${reference}`, asOfficer);
    assert.match(await casePage.text(), /policy-action-blocked\s+—\s+procurement-officer/);
    const negotiationPage = await server.get(`/cases/${reference}/negotiation`, asOfficer);
    assert.match(await negotiationPage.text(), /<form method="post" action="\/cases\/PARTITION-A-SYNTHETIC\/negotiation-agent"/);
    assert.equal((await server.get(`/cases/${reference}/negotiation-agent`, asOfficer)).status, 200);
    assert.equal((await server.post(`/cases/${reference}/negotiation-agent`, { operation: "draft" }, asOfficer)).status, 409);
    for (const suffix of ["negotiation", "correspondence"]) {
      const path = suffix === "negotiation" ? `/audit/negotiation/${reference}` :
        `/audit/correspondence/${reference}/org-amber-pine`;
      const otherPath = path.replace(reference, other);
      assert.equal((await server.get(otherPath, asAuditor)).status, 403);
      assert.equal((await server.get(path, asOfficer)).status, 403);
      const response = await server.get(path, asAuditor);
      assert.equal(response.status, 200);
      if (suffix === "correspondence") assert.equal((await response.json()).eligible, true);
    }
    assert.equal((await server.post(`/negotiation/${other}/close`, {}, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/close`, {}, asAuditor)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/close`, {}, asOfficer)).status, 200);
    for (const subject of [oid.officer, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/negotiation/${reference}/context`, context, asOfficer)).status, 403);
    assert.equal((await server.post(`/negotiation/${reference}/close`, {}, asOfficer)).status, 403);
    assert.equal((await server.get(`/cases/${reference}/negotiation-agent`, asOfficer)).status, 403);
    assert.equal((await server.get(`/audit/negotiation/${reference}`, asAuditor)).status, 403);
    assert.equal((await server.get(`/audit/correspondence/${reference}/org-amber-pine`, asAuditor)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned offer review uses current case grants for officers, staff and auditors", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.casePartitions.store(server.store, reference).run((db) => {
      db.prepare(`INSERT INTO review_tender_configuration
        VALUES (?, 'synthetic-officer', NULL, 0, 'criteria-v1', 'Synthetic criteria', 'rubric-v1', 'Synthetic rubric')`)
        .run(reference);
      db.prepare(`INSERT INTO review_procedures
        VALUES (?, '2020-05-01T09:00:00.000Z', 'criteria-v1', 'Synthetic criteria', '2020-04-01T00:00:00.000Z', NULL, NULL)`)
        .run(reference);
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session }, asAuditor = { cookie: auditor.session };
    const review = `/officer/cases/${reference}/reviews`;
    assert.equal((await server.get(`/officer/cases/${other}/reviews`, asOfficer)).status, 403);
    assert.equal((await server.get(`${review}/window`, asStaff)).status, 403);
    assert.equal((await server.get(`${review}/window`, asOfficer)).status, 200);
    assert.equal((await server.post(`${review}/open`, {}, asStaff)).status, 403);
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    assert.equal((await server.get(review, asStaff)).status, 200);
    assert.equal((await server.get(`/audit/reviews/${other}`, asAuditor)).status, 403);
    assert.equal((await server.get(`/audit/reviews/${reference}`, asOfficer)).status, 403);
    assert.equal((await server.get(`/audit/reviews/${reference}`, asAuditor)).status, 200);
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get(review, asStaff)).status, 403);
    assert.equal((await server.get(`${review}/window`, asOfficer)).status, 403);
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 403);
    assert.equal((await server.get(`/audit/reviews/${reference}`, asAuditor)).status, 403);
  } finally { await server.stop(); }
});

const seedPartitionedAwardCase = (server, reference) =>
  server.casePartitions.store(server.store, reference).run((db) => {
    db.prepare(`INSERT INTO review_tender_configuration
      VALUES (?, 'synthetic-officer', NULL, 0, 'criteria-v1', 'Synthetic criteria', 'rubric-v1', 'Synthetic rubric')`)
      .run(reference);
    db.prepare(`INSERT INTO review_procedures
      VALUES (?, '2020-05-01T09:00:00.000Z', 'criteria-v1', 'Synthetic criteria', '2020-04-01T00:00:00.000Z', NULL, NULL)`)
      .run(reference);
    db.prepare("INSERT INTO award_rubrics VALUES (?, 'rubric-v1', 'criteria-v1', 'Synthetic rubric', '2020-04-01T00:00:00.000Z')")
      .run(reference);
    db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'offer-v1', 'Synthetic offer', 100, 'accepted', 1)")
      .run(reference);
    db.prepare(`INSERT INTO offer_submissions
      (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
      evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
      confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
      VALUES ('action-v1', ?, 'org-amber-pine', 'synthetic-supplier', 'offer-v1', 'offer-v1', 100, 'Synthetic offer',
      '["evidence-v1"]', 'fixture', 'accepted', 1, 'simulated', 'positive-simulated', 1, 1, '',
      '2020-04-30T00:00:00.000Z', 'submit')`).run(reference);
    db.prepare("INSERT INTO offer_submission_evidence VALUES ('action-v1', 'evidence-v1', 'Synthetic evidence', ?, ?)")
      .run(createHash("sha256").update("Synthetic evidence").digest("hex"), reference);
  });

test("partitioned manual review and award actions stay within current case authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  const review = `/officer/cases/${reference}/reviews`;
  const award = `/officer/cases/${reference}/award`;
  try {
    await server.store.run((db) => db.prepare(
      "INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)",
    ).run(reference, new Date().toISOString()));
    await seedPartitionedAwardCase(server, reference);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session }, asAuditor = { cookie: auditor.session };
    const managed = [
      ["reviews/start", {}], ["reviews/manual", {}], ["reviews/review-v1/complete", {}],
      ["award/assessment", {}], ["award/comparison", {}], ["award/inspect", {}],
      ["award/decision", {}], ["award/sign", {}], ["award/close", {}],
    ];
    for (const [path, body] of managed) {
      assert.equal((await server.post(`/officer/cases/${other}/${path}`, body, asOfficer)).status, 403, path);
      assert.equal((await server.post(`/officer/cases/${reference}/${path}`, body, asStaff)).status, 403, path);
    }
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    const started = await server.post(`${review}/start`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", review_reference: "review-v1",
    }, asOfficer);
    assert.equal(started.status, 201);
    assert.equal((await server.post(`${review}/review-v1/complete`, { status: "failed" }, asOfficer)).status, 201);
    const manual = await server.post(`${review}/manual`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", evidence_refs: "evidence-v1",
      rationale_ref: "Synthetic manual review", review_reference: "review-v2",
    }, asOfficer);
    assert.equal(manual.status, 201);
    assert.equal((await server.post(`${award}/assessment`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", review_id: "review-v2",
      eligibility: "eligible", evidence_refs: "evidence-v1", score: "4", rationale: "Synthetic evidence reviewed",
    }, asOfficer)).status, 201);
    const comparison = await server.post(`${award}/comparison`, {}, asOfficer);
    assert.equal(comparison.status, 201);
    const { comparison_id } = await comparison.json();
    assert.equal((await server.post(`${award}/inspect`, { comparison_id }, asOfficer)).status, 201);
    const decision = await server.post(`${award}/decision`, {
      comparison_id, supplier_organisation: "org-amber-pine", reason: "Synthetic assessment",
    }, asOfficer);
    assert.equal(decision.status, 201);
    const { award_id } = await decision.json();
    assert.equal((await server.post(`${award}/sign`, { award_id }, asOfficer)).status, 201);
    assert.equal((await server.get(`/officer/cases/${other}/award`, asOfficer)).status, 403);
    assert.equal((await server.get(award, asStaff)).status, 403);
    const page = await server.get(`${award}/portal`, asOfficer);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<form method="post" action="[^"]+\/reviews\/agent"/);
    const advice = await server.post(`${award}/agent`, { comparison_id }, asOfficer);
    assert.equal(advice.status, 201);
    assert.equal((await advice.json()).status, "proposed");
    assert.equal((await server.get(`/audit/awards/${other}`, asAuditor)).status, 403);
    assert.equal((await server.get(`/audit/awards/${reference}`, asOfficer)).status, 403);
    const audit = await server.get(`/audit/awards/${reference}`, asAuditor);
    assert.equal(audit.status, 200);
    assert.equal((await audit.json()).awards.find((item) => item.award_id === award_id).decider_role, "authorised-procurement-officer");
    assert.equal((await server.post(`${award}/assessment`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", review_id: "review-v2",
      eligibility: "unresolved", evidence_refs: "evidence-v1", rationale: "Synthetic uncertainty",
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`${award}/comparison`, {}, asOfficer)).status, 409);
    assert.match(await (await server.get(`/cases/${reference}`, asOfficer)).text(), /policy-action-blocked\s+—\s+procurement-officer/);
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const [path, body] of managed) {
      assert.equal((await server.post(`/officer/cases/${reference}/${path}`, body, asOfficer)).status, 403, path);
    }
    assert.equal((await server.get(award, asOfficer)).status, 403);
    assert.equal((await server.get(`/audit/awards/${reference}`, asAuditor)).status, 403);
  } finally { await server.stop(); }
});

test("an assigned Entra officer closes a partitioned case on its award; the record stays in the partition", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  const review = `/officer/cases/${reference}/reviews`;
  const award = `/officer/cases/${reference}/award`;
  try {
    await server.store.run((db) => db.prepare(
      "INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)",
    ).run(reference, new Date().toISOString()));
    await seedPartitionedAwardCase(server, reference);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const asOfficer = { cookie: (await signIn(server, oid.officer, ["Procurement.Officer"])).session };
    const asStaff = { cookie: (await signIn(server, oid.stranger, ["Procurement.Staff"])).session };
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    assert.equal((await server.post(`${review}/start`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", review_reference: "review-v1",
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`${review}/review-v1/complete`, { status: "failed" }, asOfficer)).status, 201);
    assert.equal((await server.post(`${review}/manual`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", evidence_refs: "evidence-v1",
      rationale_ref: "Synthetic manual review", review_reference: "review-v2",
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`${award}/assessment`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-v1", review_id: "review-v2",
      eligibility: "eligible", evidence_refs: "evidence-v1", score: "4", rationale: "Synthetic evidence reviewed",
    }, asOfficer)).status, 201);
    const { comparison_id } = await (await server.post(`${award}/comparison`, {}, asOfficer)).json();
    assert.equal((await server.post(`${award}/inspect`, { comparison_id }, asOfficer)).status, 201);
    const decision = await server.post(`${award}/decision`, {
      comparison_id, supplier_organisation: "org-amber-pine", reason: "Synthetic assessment",
    }, asOfficer);
    const { award_id } = await decision.json();
    const portal = async () => (await server.get(`${award}/portal`, asOfficer)).text();
    // A simulated signature is never a case close for a signed-in person.
    assert.equal((await server.post(`${award}/sign`, { award_id }, asOfficer)).status, 201);
    assert.doesNotMatch(await portal(), /data-effort-prompt/);
    const body = { award_id, reason: "Synthetic administrative close" };
    assert.equal((await server.post(`/officer/cases/${other}/award/close`, body, asOfficer)).status, 403);
    assert.equal((await server.post(`${award}/close`, body, asStaff)).status, 403);
    const closed = await server.post(`${award}/close`, body, asOfficer);
    assert.equal(closed.status, 201);
    const closure = await closed.json();
    assert.deepEqual([closure.award_id, closure.legal_effect], [award_id, "none"]);
    assert.match(closure.closed_by, /^person-/);
    assert.match(await portal(), /data-effort-prompt/);
    assert.equal((await server.post(`${award}/close`, body, asOfficer)).status, 409);
    assert.equal((await server.post(`${award}/assessment`, {}, asOfficer)).status, 409);
    assert.equal(await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM case_closures WHERE case_reference = ?").get(reference).n), 1);
    assert.equal(await server.store.run((db) =>
      db.prepare("SELECT COUNT(*) AS n FROM case_closures").get().n), 0);
  } finally { await server.stop(); }
});

test("partitioned agents-off cases permit manual review without an automated attempt", async () => {  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const review = `/officer/cases/${reference}/reviews`;
  try {
    await server.store.run((db) => db.prepare(
      "INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual', 'Synthetic', 'officer', ?)",
    ).run(reference, new Date().toISOString()));
    await server.casePartitions.store(server.store, reference).run((db) => {
      db.prepare(`INSERT INTO review_tender_configuration
        VALUES (?, 'synthetic-officer', NULL, 0, 'criteria-v1', 'Synthetic criteria', 'rubric-v1', 'Synthetic rubric')`)
        .run(reference);
      db.prepare(`INSERT INTO review_procedures
        VALUES (?, '2020-05-01T09:00:00.000Z', 'criteria-v1', 'Synthetic criteria', '2020-04-01T00:00:00.000Z',
          '2020-05-01T10:00:00.000Z', 'synthetic-officer')`).run(reference);
      db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'offer-v1', 'Synthetic offer', 100, 'accepted', 1)")
        .run(reference);
      db.prepare(`INSERT INTO offer_submissions
        (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
        VALUES ('action-v1', ?, 'org-amber-pine', 'synthetic-supplier', 'offer-v1', 'offer-v1', 100, 'Synthetic offer',
        '["evidence-v1"]', 'fixture', 'accepted', 1, 'simulated', 'positive-simulated', 1, 1, '',
        '2020-04-30T00:00:00.000Z', 'submit')`).run(reference);
      db.prepare("INSERT INTO offer_submission_evidence VALUES ('action-v1', 'evidence-v1', 'Synthetic evidence', ?, ?)")
        .run(createHash("sha256").update("Synthetic evidence").digest("hex"), reference);
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    const input = { supplier_organisation: "org-amber-pine", offer_version: "offer-v1" };
    const automated = await server.post(`${review}/start`, input, asOfficer);
    assert.equal(automated.status, 409);
    assert.equal((await automated.json()).reason, "agents-off");
    const manual = await server.post(`${review}/manual`, {
      ...input, evidence_refs: "evidence-v1", rationale_ref: "Synthetic manual review", review_reference: "review-manual",
    }, asOfficer);
    assert.equal(manual.status, 201);
    assert.equal((await manual.json()).status, "manual-assessment-completed");
    assert.equal(server.inference.calls.length, 0);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`${review}/manual`, input, asOfficer)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned evaluation and comparison enforce assignment, pauses and current case authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  const review = `/officer/cases/${reference}/reviews`;
  const award = `/officer/cases/${reference}/award`;
  const input = { supplier_organisation: "org-amber-pine", offer_version: "offer-v1" };
  const pause = async (scope) => {
    const request = scope === "global" ? { scope } : scope === "agent" ? { scope, agentId: "evaluation" }
      : { scope, caseReference: reference };
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => pauseAgents(db, { ...request, pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
  };
  const unpause = async (scope) => {
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
  };
  try {
    await server.casePartitions.store(server.store, reference).run((db) => {
      db.prepare(`INSERT INTO review_tender_configuration
        VALUES (?, 'synthetic-officer', NULL, 0, 'criteria-v1', 'Synthetic criteria', 'rubric-v1', 'Synthetic rubric')`)
        .run(reference);
      db.prepare(`INSERT INTO review_procedures
        VALUES (?, '2020-05-01T09:00:00.000Z', 'criteria-v1', 'Synthetic criteria', '2020-04-01T00:00:00.000Z', NULL, NULL)`)
        .run(reference);
      db.prepare("INSERT INTO award_rubrics VALUES (?, 'rubric-v1', 'criteria-v1', 'Synthetic rubric', '2020-04-01T00:00:00.000Z')")
        .run(reference);
      db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'offer-v1', 'Synthetic offer', 100, 'accepted', 1)")
        .run(reference);
      db.prepare(`INSERT INTO offer_submissions
        (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
        evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
        confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
        VALUES ('action-v1', ?, 'org-amber-pine', 'synthetic-supplier', 'offer-v1', 'offer-v1', 100, 'Synthetic offer',
        '["evidence-v1"]', 'fixture', 'accepted', 1, 'simulated', 'positive-simulated', 1, 1, '',
        '2020-04-30T00:00:00.000Z', 'submit')`).run(reference);
      db.prepare("INSERT INTO offer_submission_evidence VALUES ('action-v1', 'evidence-v1', 'Synthetic evidence', ?, ?)")
        .run(createHash("sha256").update("Synthetic evidence").digest("hex"), reference);
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    assert.ok(officer.session);
    assert.ok(staff.session);
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    const unlinked = await server.post(`${review}/agent`, input, asOfficer);
    assert.equal(unlinked.status, 409);
    assert.equal((await unlinked.json()).reason, "unlinked-workflow");
    await server.store.run((db) =>
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString()));
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${review}/agent`, input, asOfficer);
      assert.equal(response.status, 409, scope);
      const body = await response.json();
      assert.equal(body.reason, "agent-paused", `${scope}: ${JSON.stringify(body)}`);
      assert.equal(server.inference.calls.length, 0, scope);
      await unpause(scope);
    }
    const proposal = await server.post(`${review}/agent`, input, asOfficer);
    const run = await proposal.json();
    assert.equal(proposal.status, 201, JSON.stringify(run));
    const route = `${review}/agent/${run.runId}`;
    assert.equal((await server.get(route, asOfficer)).status, 200);
    assert.equal((await server.post(`${route}/qualification`, {
      case_id: "REVIEW-001", path: "scripted", contract_hash: "a".repeat(64),
    }, asOfficer)).status, 200);
    assert.equal((await server.post(`${route}/decision`, {
      decision: "approved", output_hash: run.record.outputHash,
    }, asOfficer)).status, 201);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${route}/apply`, {}, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      await unpause(scope);
    }
    const applied = await server.post(`${route}/apply`, {}, asOfficer);
    assert.equal(applied.status, 201, await applied.text());
    const state = await (await server.get(review, asOfficer)).json();
    assert.equal(state.suppliers[0].selected_review.agent_run_id, run.runId);
    assert.equal(server.inference.calls.length, 1);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM offer_reviews WHERE tender_id = ?")
      .get(reference).n), 0);
    assert.equal((await server.post(`${award}/assessment`, {
      ...input, review_id: run.review_id, eligibility: "eligible", evidence_refs: "evidence-v1",
      score: "4", rationale: "Synthetic evidence reviewed",
    }, asOfficer)).status, 201);
    const comparison = await server.post(`${award}/comparison`, {}, asOfficer);
    assert.equal(comparison.status, 201);
    const { comparison_id } = await comparison.json();
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${award}/agent`, { comparison_id }, asOfficer);
      assert.equal(response.status, 409, scope);
      const body = await response.json();
      assert.equal(body.reason, "agent-paused", `${scope}: ${JSON.stringify(body)}`);
      assert.equal(server.inference.calls.length, 1, scope);
      await unpause(scope);
    }
    const advice = await server.post(`${award}/agent`, { comparison_id }, asOfficer);
    const awardRun = await advice.json();
    assert.equal(advice.status, 201, JSON.stringify(awardRun));
    const awardRoute = `${award}/agent/${awardRun.runId}`;
    assert.equal((await server.get(awardRoute, asOfficer)).status, 200);
    assert.equal((await server.post(`${awardRoute}/qualification`, {
      case_id: "AWARD-001", path: "scripted", contract_hash: "a".repeat(64),
    }, asOfficer)).status, 200);
    assert.equal((await server.post(`${awardRoute}/decision`, {
      decision: "approved", output_hash: awardRun.record.outputHash,
    }, asOfficer)).status, 201);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${awardRoute}/apply`, {}, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      await unpause(scope);
    }
    const appliedAdvice = await server.post(`${awardRoute}/apply`, {}, asOfficer);
    assert.equal(appliedAdvice.status, 201, await appliedAdvice.text());
    const awardState = await (await server.get(award, asOfficer)).json();
    assert.equal(awardState.agent_advice.find((item) => item.run_id === awardRun.runId).status, "applied");
    assert.equal(server.inference.calls.length, 2);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM award_comparison_advice WHERE tender_id = ?")
      .get(reference).n), 0);
    assert.equal((await server.post(`${review}/agent`, input, asStaff)).status, 403);
    assert.equal((await server.post(`/officer/cases/${other}/reviews/agent`, input, asOfficer)).status, 403);
    assert.equal((await server.post(`${award}/agent`, { comparison_id }, asStaff)).status, 403);
    assert.equal((await server.post(`/officer/cases/${other}/award/agent`, { comparison_id }, asOfficer)).status, 403);
    for (const path of [route, awardRoute]) {
      assert.equal((await server.get(path, asStaff)).status, 403);
      assert.equal((await server.get(path.replace(reference, other), asOfficer)).status, 403);
      for (const action of ["decision", "apply", "qualification"]) {
        assert.equal((await server.post(`${path}/${action}`, {}, asStaff)).status, 403, action);
        assert.equal((await server.post(`${path.replace(reference, other)}/${action}`, {}, asOfficer)).status, 403, action);
      }
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`${review}/agent`, input, asOfficer)).status, 403);
    assert.equal((await server.post(`${award}/agent`, { comparison_id }, asOfficer)).status, 403);
    for (const path of [route, awardRoute]) {
      assert.equal((await server.get(path, asOfficer)).status, 403);
      for (const action of ["decision", "apply", "qualification"]) {
        assert.equal((await server.post(`${path}/${action}`, {}, asOfficer)).status, 403, action);
      }
    }
  } finally { await server.stop(); }
});

test("partitioned offer observations use shared case roles and supplier membership", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => {
      for (const id of [reference, other]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(id);
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-other')").run(id);
      }
      db.prepare("INSERT INTO access_people VALUES ('synthetic-agent', 'org-amber-pine', 'agent')").run();
      db.prepare(`INSERT INTO access_events (actor, organisation, subject, case_id, action, event, result, reason, created_at)
        VALUES ('synthetic-agent', 'org-amber-pine', 'synthetic-agent', ?, 'view-offers', 'offer-view', 'allowed', 'synthetic', ?)`)
        .run(reference, new Date().toISOString());
    });
    for (const id of [reference, other]) {
      await server.casePartitions.store(server.store, id).run((db) => {
        db.prepare("INSERT INTO offer_tenders VALUES (?, '2020-01-01T00:00:00.000Z', 0)").run(id);
        db.prepare("INSERT INTO offer_procedure VALUES (?, 0, 1)").run(id);
        db.prepare("INSERT INTO offer_observation_scopes VALUES (?)").run(id);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'offer-a', ?, 100, 'accepted', 1)")
          .run(id, `OBSERVATION-PRIVATE-${id}`);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-other', 'offer-b', 'OTHER-OBSERVATION-PRIVATE', 200, 'accepted', 1)")
          .run(id);
        db.prepare(`INSERT INTO offer_events (tender_id, supplier_org, kind, action_id, actor_id, offer_version, status, created_at)
          VALUES (?, 'org-amber-pine', 'action', 'legacy-action', 'synthetic-agent', 'offer-a', 'accepted', ?)`)
          .run(id, new Date().toISOString());
      });
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session }, asAuditor = { cookie: auditor.session }, asSupplier = { cookie: supplier.session };
    const officerRoutes = [
      "/officer/cases/{case}/offer-readiness", "/officer/cases/{case}/deadline-snapshot",
      "/officer/cases/{case}/offer-register",
    ];
    const auditRoutes = [
      "/audit/offers/{case}", "/audit/offer-history/{case}", "/gateway/audit/cases/{case}",
      "/audit/access/cases/{case}", "/audit/a2a/{case}", "/officer/cases/{case}/deadline-snapshot",
    ];
    const supplierRoutes = ["/supplier/cases/{case}/offer-history"];
    const request = (id, path, headers) => server.get(path.replaceAll("{case}", id), headers);
    for (const [routes, headers] of [[officerRoutes, asOfficer], [auditRoutes, asAuditor], [supplierRoutes, asSupplier]]) {
      for (const path of routes) {
        assert.equal((await request(reference, path, headers)).status, 200, path);
        assert.equal((await request(other, path, headers)).status, 403, path);
      }
    }
    for (const path of officerRoutes) assert.equal((await request(reference, path, asSupplier)).status, 403, path);
    for (const path of auditRoutes.filter((item) => !item.includes("deadline-snapshot"))) {
      assert.equal((await request(reference, path, asOfficer)).status, 403, path);
    }
    assert.equal((await request(reference, supplierRoutes[0], asOfficer)).status, 403);
    const history = await (await request(reference, supplierRoutes[0], asSupplier)).text();
    assert.match(history, /supplier-xroad-gateway/);
    assert.doesNotMatch(history, /org-other|OTHER-OBSERVATION-PRIVATE|PARTITION-B-SYNTHETIC/);
    const sharedAudit = await (await request(reference, "/audit/access/cases/{case}", asAuditor)).text();
    assert.match(sharedAudit, /synthetic-agent/);
    const gatewayPath = `/gateway/audit/cases/${reference}`;
    assert.ok(await server.casePartitions.store(server.store, reference).run((db) => db.prepare(
      "SELECT 1 FROM gateway_exchanges WHERE path = ?").get(gatewayPath)));
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM gateway_exchanges WHERE path = ?")
      .get(gatewayPath).n), 0);
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = 'org-amber-pine'")
      .run(reference));
    assert.equal((await request(reference, supplierRoutes[0], asSupplier)).status, 403);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(reference));
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const [routes, headers] of [[officerRoutes, asOfficer], [auditRoutes, asAuditor], [supplierRoutes, asSupplier]]) {
      for (const path of routes) assert.equal((await request(reference, path, headers)).status, 403, path);
    }
  } finally { await server.stop(); }
});

test("partitioned agent execution requires a recorded governing assignment", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const path = `/cases/${reference}/audit-agent`;
  try {
    await server.store.run((db) => {
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'off', 'manual-non-randomised', 'Synthetic', 'officer', ?)")
        .run("PARTITION-B-SYNTHETIC", new Date().toISOString());
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.ok(admin.session);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-buyer",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.ok(officer.session);
    const refused = await server.post(path, {}, { cookie: officer.session });
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).reason, "unlinked-workflow");
    assert.equal(server.inference.calls.length, 0);
    await server.store.run((db) => {
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual-non-randomised', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString());
    });
    const proposed = await server.post(path, {}, { cookie: officer.session });
    assert.equal(proposed.status, 201);
    const run = await proposed.json();
    assert.equal((await server.post(`${path}/${run.runId}/decision`, {
      decision: "approved", output_hash: run.record.outputHash,
    }, { cookie: officer.session })).status, 200);
    await server.store.run((db) =>
      db.prepare("UPDATE case_agent_assignments SET mode = 'off' WHERE case_reference = ?").run(reference));
    const switchedOff = await server.post(`${path}/${run.runId}/publish`, {}, { cookie: officer.session });
    assert.equal(switchedOff.status, 409);
    assert.equal((await switchedOff.json()).reason, "agents-off");
    await server.store.run((db) =>
      db.prepare("DELETE FROM case_agent_assignments WHERE case_reference = ?").run(reference));
    const application = await server.post(`${path}/${run.runId}/publish`, {}, { cookie: officer.session });
    assert.equal(application.status, 409);
    assert.equal((await application.json()).reason, "unlinked-workflow");
    await server.store.run((db) => db.prepare("INSERT INTO case_workflow_links VALUES (?, ?, 'Synthetic', 'officer', ?)")
      .run(reference, "PARTITION-B-SYNTHETIC", new Date().toISOString()));
    const linkedElsewhere = await server.post(path, {}, { cookie: officer.session });
    assert.equal(linkedElsewhere.status, 409);
    assert.equal((await linkedElsewhere.json()).reason, "unlinked-workflow");
    assert.equal(server.inference.calls.length, 1);
  } finally { await server.stop(); }
});

test("partitioned audit agent honors shared and case-local pauses before run and publication", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const base = `/cases/${reference}/audit-agent`;
  const pause = async (scope) => {
    const request = scope === "global" ? { scope } : scope === "agent" ? { scope, agentId: "audit-transparency" }
      : { scope, caseReference: reference };
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => pauseAgents(db, { ...request, pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
  };
  const unpause = async (scope) => {
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
  };
  try {
    await server.store.run((db) => {
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual-non-randomised', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString());
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.ok(admin.session);
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-buyer" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: reference, action: "grant" }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    assert.ok(officer.session);
    assert.ok(staff.session);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(base, {}, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      assert.equal(server.inference.calls.length, 0, scope);
      await unpause(scope);
    }
    await server.store.run((db) => pauseAgents(db, {
      scope: "agent", agentId: "some-other-agent", pausedBy: "synthetic-authority", reason: "Synthetic pause",
    }));
    const proposed = await server.post(base, {}, asOfficer);
    const run = await proposed.json();
    assert.equal(proposed.status, 201, JSON.stringify(run));
    assert.equal(server.inference.calls.length, 1);
    await unpause("agent");
    assert.equal((await server.post(`${base}/${run.runId}/decision`, {
      decision: "approved", output_hash: run.record.outputHash,
    }, asOfficer)).status, 200);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${base}/${run.runId}/publish`, {}, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      await unpause(scope);
    }
    assert.equal((await server.post(`${base}/${run.runId}/publish`, {}, asOfficer)).status, 201);
    assert.equal((await server.post(base, {}, asStaff)).status, 403);
    assert.equal((await server.post("/cases/PARTITION-B-SYNTHETIC/audit-agent", {}, asOfficer)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(base, {}, asOfficer)).status, 403);
    assert.equal((await server.post(`${base}/${run.runId}/publish`, {}, asOfficer)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned requirement agent enforces case authority and pause checks", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const base = `/cases/${reference}/requirements-agent`;
  const runId = "11111111-2222-4333-8444-555555555555";
  const outputHash = "synthetic-approved-output";
  const pause = async (scope) => {
    const request = scope === "global" ? { scope } : scope === "agent" ? { scope, agentId: "requirement-structuring" }
      : { scope, caseReference: reference };
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => pauseAgents(db, { ...request, pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
  };
  const unpause = async (scope) => {
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
  };
  try {
    await server.store.run((db) =>
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString()));
    await server.casePartitions.store(server.store, reference).run((db) => {
      const output = { requirement: { description: "Synthetic approved draft", quantity: 3 },
        notice: { title: "Synthetic approved notice" }, uncertainties: [] };
      const actions = [
        { action: "prepare-requirements-draft", summary: output.requirement.description, payload: output.requirement },
        { action: "prepare-notice-draft", summary: output.notice.title, payload: output.notice },
      ];
      db.prepare(`INSERT INTO agent_runs (run_id, case_reference, agent_id, agent_version, model_json, requested_by,
        status, problems_json, input_hash, output_hash, output_json, proposals_json, policy_json, started_at,
        completed_at, duration_ms, permitted_actions_json)
        VALUES (?, ?, 'requirement-structuring', 'synthetic@1', '{}', 'synthetic-officer', 'proposed', '[]',
          'synthetic-input', ?, ?, ?, '[]', ?, ?, 0, ?)`)
        .run(runId, reference, outputHash, JSON.stringify(output), JSON.stringify(actions), new Date().toISOString(),
          new Date().toISOString(), JSON.stringify(actions.map((action) => action.action)));
      const noticeContext = syntheticNoticeContexts.fixture;
      db.prepare("INSERT INTO notice_validation_contexts VALUES ('synthetic', ?, 'active')")
        .run(JSON.stringify(noticeContext));
      db.prepare(`INSERT INTO requirement_proposal_inputs
        (run_id, case_reference, requirement_version, notice_version, validation_context, validation_context_hash)
        VALUES (?, ?, ?, 0, 'synthetic', ?)`)
        .run(runId, reference, "PARTITION-A-REQ-V1", noticeContextHash(noticeContext));
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.ok(admin.session);
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-buyer" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: reference, action: "grant" }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    assert.ok(officer.session);
    assert.ok(staff.session);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      assert.equal((await server.post(`${base}/propose`, { context: "missing" }, asOfficer)).status, 303, scope);
      assert.match(await (await server.get(base, asOfficer)).text(), /agent is paused by a recorded authority decision/);
      assert.equal(server.inference.calls.length, 0, scope);
      await unpause(scope);
    }
    assert.equal((await server.post(`${base}/propose`, { context: "missing" }, asOfficer)).status, 303);
    assert.equal(server.inference.calls.length, 1, "an unpaused assigned officer can request inference");
    assert.equal((await server.post(`${base}/approve`, { run_id: runId, output_hash: outputHash }, asOfficer)).status, 303);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(`${base}/apply`, { run_id: runId }, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.match(await response.text(), /agent-paused/, scope);
      await unpause(scope);
    }
    assert.equal((await server.post(`${base}/apply`, { run_id: runId }, asOfficer)).status, 303);
    assert.match(await (await server.get(`/cases/${reference}`, asOfficer)).text(), /Synthetic approved draft/);
    const actions = ["propose", "approve", "reject", "apply"];
    for (const action of actions) {
      assert.equal((await server.post(`${base}/${action}`, { run_id: runId }, asStaff)).status, 403, action);
      assert.equal((await server.post(`/cases/PARTITION-B-SYNTHETIC/requirements-agent/${action}`, { run_id: runId }, asOfficer)).status, 403, action);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    for (const action of actions) {
      assert.equal((await server.post(`${base}/${action}`, { run_id: runId }, asOfficer)).status, 403, action);
    }
  } finally { await server.stop(); }
});

test("partitioned clarification agent checks pauses and distributes only to shared case members", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const base = `/cases/${reference}/clarification-agent`;
  const pause = async (scope) => {
    const request = scope === "global" ? { scope } : scope === "agent" ? { scope, agentId: "buyer-clarification" }
      : { scope, caseReference: reference };
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => pauseAgents(db, { ...request, pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
  };
  const unpause = async (scope) => {
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
  };
  try {
    await server.casePartitions.store(server.store, reference).run((db) => {
      db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(reference, "policy-limits-v3");
    });
    await server.store.run((db) => {
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString());
      for (const organisation of ["org-amber-pine", "org-other"]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation);
      }
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-buyer"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.stranger, "Procurement.Staff", "org-buyer"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asSupplier = { cookie: supplier.session }, asStaff = { cookie: staff.session };
    assert.ok(officer.session);
    assert.ok(supplier.session);
    assert.ok(staff.session);
    assert.equal((await server.post(`/limits/${reference}/publish`, {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 201);
    const question = await server.post(`/supplier/cases/${reference}/questions`, { text: "Synthetic delivery question" }, asSupplier);
    assert.equal(question.status, 201);
    const questionId = (await question.json()).question_id;
    assert.equal((await server.post(`/cases/${reference}/clarification-clearances`, {
      question_id: questionId, clarification: "Synthetic common answer", case_limits_version: "case-limits-v1", confirm_review: "yes",
    }, asOfficer)).status, 201);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(base, { operation: "draft", question_id: questionId }, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      assert.equal(server.inference.calls.length, 0, scope);
      await unpause(scope);
    }
    const proposed = await server.post(base, { operation: "draft", question_id: questionId }, asOfficer);
    const run = await proposed.json();
    assert.equal(proposed.status, 201, JSON.stringify(run));
    assert.equal(server.inference.calls.length, 1);
    assert.equal((await server.post(base, {
      operation: "approve", run_id: run.runId, output_hash: run.record.outputHash,
    }, asOfficer)).status, 200);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(base, { operation: "apply", run_id: run.runId }, asOfficer);
      assert.equal(response.status, 409, scope);
      assert.equal((await response.json()).reason, "agent-paused", scope);
      await unpause(scope);
    }
    assert.equal((await server.post(base, { operation: "apply", run_id: run.runId }, asOfficer)).status, 200);
    assert.match(await (await server.get(`/supplier/cases/${reference}/clarifications`, asSupplier)).text(), /Synthetic common answer/);
    assert.deepEqual(await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("SELECT organisation FROM clarification_recipients ORDER BY organisation").all().map((row) => row.organisation)),
    ["org-amber-pine", "org-other"]);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM common_clarifications WHERE case_reference = ?")
      .get(reference).n), 0);
    for (const operation of ["draft", "approve", "reject", "apply", "qualification"]) {
      assert.equal((await server.post(base, { operation, run_id: run.runId }, asStaff)).status, 403, operation);
      assert.equal((await server.post("/cases/PARTITION-B-SYNTHETIC/clarification-agent", { operation }, asOfficer)).status, 403, operation);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    for (const operation of ["draft", "approve", "reject", "apply", "qualification"]) {
      assert.equal((await server.post(base, { operation, run_id: run.runId }, asOfficer)).status, 403, operation);
    }
  } finally { await server.stop(); }
});

test("partitioned negotiation agent enforces pauses and shared recipients", async () => {
  const term = "delivery-adjustment-units";
  const server = await startWithCasePartitions(createOfficerServer, true, {
    "buyer-negotiation": () => ({ action: "propose-negotiation-position", term, proposedValue: 105,
      caseVersion: "CASE-001", rationale: "Synthetic rationale" }),
  });
  const reference = "PARTITION-A-SYNTHETIC";
  const base = `/cases/${reference}/negotiation-agent`;
  const pause = async (scope) => {
    const request = scope === "global" ? { scope } : scope === "agent" ? { scope, agentId: "buyer-negotiation" }
      : { scope, caseReference: reference };
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => pauseAgents(db, { ...request, pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
  };
  const unpause = async (scope) => {
    const target = scope === "case" ? server.casePartitions.store(server.store, reference) : server.store;
    await target.run((db) => db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
  };
  try {
    await server.store.run((db) => {
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)")
        .run(reference, new Date().toISOString());
      for (const organisation of ["org-amber-pine", "org-other"]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation);
      }
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-buyer"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.stranger, "Procurement.Staff", "org-buyer"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asSupplier = { cookie: supplier.session }, asStaff = { cookie: staff.session };
    assert.ok(officer.session);
    assert.ok(supplier.session);
    assert.ok(staff.session);
    assert.equal((await server.post(`/negotiation/${reference}/procedure`, {
      procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCUMENTS",
      negotiation_conditions: "Negotiation covers the delivery adjustment for eligible suppliers.",
      rule_context: JSON.stringify(deliveryRuleContext),
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`/negotiation/${reference}/envelope`, {
      policy_version: negotiationRules.version, case_version: "CASE-001", term, baseline: "100", minimum: "100", maximum: "110",
    }, asOfficer)).status, 201);
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(base, { operation: "draft", term, objective: "105 units" }, asOfficer);
      assert.equal(response.status, 409, scope);
      const body = await response.json();
      assert.equal(body.reason, "agent-paused", `${scope}: ${JSON.stringify(body)}`);
      assert.equal(server.inference.calls.length, 0, scope);
      await unpause(scope);
    }
    const proposed = await server.post(base, { operation: "draft", term, objective: "105 units" }, asOfficer);
    const run = await proposed.json();
    assert.equal(proposed.status, 201, JSON.stringify(run));
    assert.equal(server.inference.calls.length, 1);
    assert.deepEqual((await server.journal.open(reference, 10)).map((call) => [call.caseReference, call.store]),
      [[reference, { kind: "case-partition", partitionId: `case_${reference}` }]]);
    assert.equal((await server.post(base, {
      operation: "approve", run_id: run.runId, output_hash: run.record.outputHash, message_hash: run.messageHash,
    }, asOfficer)).status, 200);
    await server.store.run((db) => {
      db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?").run(reference, "org-other");
      db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, "org-new");
    });
    for (const scope of ["global", "agent", "case"]) {
      await pause(scope);
      const response = await server.post(base, { operation: "apply", run_id: run.runId }, asOfficer);
      assert.equal(response.status, 409, scope);
      const body = await response.json();
      assert.equal(body.reason, "agent-paused", `${scope}: ${JSON.stringify(body)}`);
      await unpause(scope);
    }
    const applied = await server.post(base, { operation: "apply", run_id: run.runId }, asOfficer);
    assert.equal(applied.status, 200, await applied.text());
    assert.match(await (await server.get(`/supplier/cases/${reference}/negotiation`, asSupplier)).text(), /105 units/);
    assert.deepEqual(await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("SELECT organisation FROM negotiation_position_recipients ORDER BY organisation").all().map((row) => row.organisation)),
    ["org-amber-pine", "org-new"]);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM negotiation_positions WHERE case_reference = ?")
      .get(reference).n), 0);
    for (const operation of ["draft", "approve", "reject", "apply", "qualification"]) {
      assert.equal((await server.post(base, { operation, run_id: run.runId }, asStaff)).status, 403, operation);
      assert.equal((await server.post("/cases/PARTITION-B-SYNTHETIC/negotiation-agent", { operation }, asOfficer)).status, 403, operation);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    for (const operation of ["draft", "approve", "reject", "apply", "qualification"]) {
      assert.equal((await server.post(base, { operation, run_id: run.runId }, asOfficer)).status, 403, operation);
    }
  } finally { await server.stop(); }
});

test("partitioned case creation copies only the selected notice validation context into the new partition", async () => {
  const server = await startWithCasePartitions();
  const reference = "NOTICE-CONTEXT-SYNTHETIC";
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-buyer",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const created = await server.post("/cases", {
      reference, need: "Synthetic notice context", quantity: "1", agent_mode: "off",
      assignment_reason: "Synthetic", context: "fixture",
    }, { cookie: officer.session });
    assert.equal(created.status, 303);
    const shared = await server.store.run((db) =>
      db.prepare("SELECT context_json FROM notice_validation_contexts WHERE id = 'fixture'").get().context_json);
    assert.deepEqual(await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("SELECT id, context_json FROM notice_validation_contexts").all().map((row) => ({ ...row }))),
    [{ id: "fixture", context_json: shared }]);
  } finally { await server.stop(); }
});

test("model-driven partitioned case creation stays refused regardless of pause scope", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.ok(admin.session);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-buyer",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: reference, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.ok(officer.session);
    const asOfficer = { cookie: officer.session };
    const before = await server.casePartitions.store(server.store, reference).run((db) => [
      db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get().n,
      db.prepare("SELECT COUNT(*) AS n FROM agent_run_decisions").get().n,
      db.prepare("SELECT COUNT(*) AS n FROM agent_run_applications").get().n,
    ]);
    for (const scope of ["none", "global", "agent", "case"]) {
      if (scope === "global" || scope === "agent") await server.store.run((db) => pauseAgents(db, scope === "global"
        ? { scope, pausedBy: "synthetic-authority", reason: "Synthetic pause" }
        : { scope, agentId: "requirement-structuring", pausedBy: "synthetic-authority", reason: "Synthetic pause" }));
      if (scope === "case") await server.casePartitions.store(server.store, reference).run((db) => pauseAgents(db, {
        scope, caseReference: reference, pausedBy: "synthetic-authority", reason: "Synthetic pause",
      }));
      const creation = await server.post("/cases", {
        reference: "MODEL-PAUSE-SYNTHETIC", need: "Synthetic", agent_mode: "assisted",
        assignment_reason: "Synthetic", draft_mode: "model", context: "missing",
      }, asOfficer);
      assert.equal(creation.status, 409, `${scope}: model-driven case creation`);
      const randomised = await server.post("/cases", {
        reference: "MODEL-PAUSE-SYNTHETIC", need: "Synthetic", agent_mode: "randomised",
        assignment_reason: "Synthetic", draft_mode: "model", quantity: "1", context: "missing",
      }, asOfficer);
      assert.equal(randomised.status, 409, `${scope}: randomised case creation`);
      if (scope === "global" || scope === "agent") await server.store.run((db) =>
        db.prepare("DELETE FROM agent_pauses WHERE scope = ?").run(scope));
    }
    assert.equal(server.inference.calls.length, 0);
    assert.deepEqual(await server.casePartitions.store(server.store, reference).run((db) => [
      db.prepare("SELECT COUNT(*) AS n FROM agent_runs").get().n,
      db.prepare("SELECT COUNT(*) AS n FROM agent_run_decisions").get().n,
      db.prepare("SELECT COUNT(*) AS n FROM agent_run_applications").get().n,
    ]), before);
  } finally { await server.stop(); }
});

test("partitioned transparency records and traces require current case authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  const organisation = "org-transparency-supplier";
  const routes = ["record", "record/download", "timeline"];
  try {
    await server.store.run((db) => {
      for (const [tender, member] of [[reference, organisation], [reference, "org-other"], [other, organisation]]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(tender, member);
      }
    });
    for (const [tender, member, text] of [
      [reference, organisation, "OWN-SYNTHETIC-QUESTION"],
      [reference, "org-other", "OTHER-SUPPLIER-QUESTION"],
      [other, organisation, "OTHER-CASE-QUESTION"],
    ]) {
      await server.casePartitions.store(server.store, tender).run((db) => {
        db.prepare(`INSERT INTO supplier_questions
          (id, case_reference, organisation, actor, text, created_at)
          VALUES (?, ?, ?, 'synthetic-actor', ?, '2026-01-01T10:00:00Z')`)
          .run(text, tender, member, text);
      });
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.ok(admin.session);
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, org] of [
      [oid.supplier, "Supplier.Representative", organisation],
      [oid.auditor, "Procurement.Auditor", "org-audit"],
      [oid.officer, "Procurement.Officer", "org-buyer"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: org }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: reference, action: "grant" }, asAdmin)).status, 303);
    }
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"], { amr: ["pwd", "mfa"] });
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.ok(supplier.session);
    assert.ok(auditor.session);
    assert.ok(officer.session);
    const asSupplier = { cookie: supplier.session };
    const asAuditor = { cookie: auditor.session };
    const asOfficer = { cookie: officer.session };
    const delivered = [];
    for (const route of routes) {
      const path = `/supplier/cases/${reference}/${route}`;
      const response = await server.get(path, asSupplier);
      assert.equal(response.status, 200, route);
      const body = await response.text();
      assert.match(body, /OWN-SYNTHETIC-QUESTION/);
      assert.doesNotMatch(body, /OTHER-SUPPLIER-QUESTION|OTHER-CASE-QUESTION/);
      delivered.push(body);
      assert.equal((await server.get(`/supplier/cases/${other}/${route}`, asSupplier)).status, 403);
      assert.equal((await server.get(path, asAuditor)).status, 403);
      assert.equal((await server.get(path, asOfficer)).status, 403);
    }
    const tracePath = `/audit/transparency/${reference}/trace`;
    const trace = await server.get(tracePath, asAuditor);
    assert.equal(trace.status, 200);
    const audit = await trace.json();
    assert.deepEqual(audit.participants.map((p) => p.organisation), ["org-other", organisation]);
    assert.deepEqual(audit.supplier_deliveries.map((d) => d.body), delivered);
    assert.equal((await server.get(`/audit/transparency/${other}/trace`, asAuditor)).status, 403);
    assert.equal((await server.get(tracePath, asSupplier)).status, 403);
    assert.equal((await server.get(tracePath, asOfficer)).status, 403);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT COUNT(*) AS n FROM transparency_deliveries WHERE case_id = ?").get(reference).n), 0);

    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, organisation));
    for (const route of routes) assert.equal((await server.get(`/supplier/cases/${reference}/${route}`, asSupplier)).status, 403);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation));
    for (const subject of [oid.supplier, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: reference, action: "revoke" }, asAdmin)).status, 303);
    }
    for (const route of routes) assert.equal((await server.get(`/supplier/cases/${reference}/${route}`, asSupplier)).status, 403);
    assert.equal((await server.get(tracePath, asAuditor)).status, 403);
  } finally { await server.stop(); }
});

test("partitioned supplier lists contain only currently assigned member cases", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => {
      for (const id of [reference, other]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(id);
      }
    });
    for (const id of [reference, other]) {
      await server.casePartitions.store(server.store, id).run((db) => {
        db.prepare("INSERT INTO offer_tenders VALUES (?, '2099-12-31T23:59:59.000Z', 0)").run(id);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'draft-1', ?, 100, 'draft', 0)")
          .run(id, `LIST-PRIVATE-${id}`);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-other', 'draft-2', 'OTHER-LIST-PRIVATE', 200, 'draft', 0)")
          .run(id);
      });
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.supplier, role: "Supplier.Representative", organisation: "org-amber-pine",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.supplier}/case-assignments`;
    assert.equal((await server.post(assignment, { case: reference, action: "grant" }, asAdmin)).status, 303);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asSupplier = { cookie: supplier.session };
    for (const path of ["/workspace/supplier", "/supplier/tenders/offers"]) {
      const response = await server.get(path, asSupplier);
      assert.equal(response.status, 200, path);
      const body = await response.text();
      assert.match(body, new RegExp(reference));
      assert.doesNotMatch(body, /PARTITION-B-SYNTHETIC|OTHER-LIST-PRIVATE/);
      assert.equal((await server.get(path, asAdmin)).status, 403, path);
    }
    await server.store.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = '[\"legacy\"]' WHERE case_reference = ?")
      .run(reference));
    for (const path of ["/workspace/supplier", "/supplier/tenders/offers"]) {
      const response = await server.get(path, asSupplier);
      assert.equal(response.status, 409, path);
      assert.doesNotMatch(await response.text(), /LIST-PRIVATE/);
    }
    await server.store.run((db) => {
      db.prepare("UPDATE case_partition_map SET unassigned_tables = '[]' WHERE case_reference = ?").run(reference);
      db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = 'org-amber-pine'").run(reference);
    });
    for (const path of ["/workspace/supplier", "/supplier/tenders/offers"]) {
      const response = await server.get(path, asSupplier);
      assert.equal(response.status, 200, path);
      assert.doesNotMatch(await response.text(), /PARTITION-A-SYNTHETIC|PARTITION-B-SYNTHETIC/);
    }
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(reference));
    assert.equal((await server.post(assignment, { case: reference, action: "revoke" }, asAdmin)).status, 303);
    for (const path of ["/workspace/supplier", "/supplier/tenders/offers"]) {
      const response = await server.get(path, asSupplier);
      assert.equal(response.status, 200, path);
      assert.doesNotMatch(await response.text(), /PARTITION-A-SYNTHETIC|PARTITION-B-SYNTHETIC/);
    }
  } finally { await server.stop(); }
});

test("partitioned supplier offers and SME confirmations require current case and membership authority", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => {
      for (const id of [reference, other]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(id);
      }
    });
    for (const id of [reference, other]) {
      await server.casePartitions.store(server.store, id).run((db) => {
        db.prepare("INSERT INTO case_limit_configuration VALUES (?, 'policy-limits-v3')").run(id);
        db.prepare("INSERT INTO offer_tenders VALUES (?, '2099-12-31T23:59:59.000Z', 0)").run(id);
        db.prepare("INSERT INTO offer_procedure VALUES (?, 0, 1)").run(id);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'draft-1', ?, 100, 'draft', 0)")
          .run(id, `PRIVATE-${id}`);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-other', 'draft-2', 'OTHER-SUPPLIER-PRIVATE', 200, 'draft', 0)")
          .run(id);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'draft-api', 'API-SUPPLIER-OFFER', 120, 'draft', 0)")
          .run(id);
        db.prepare("INSERT INTO offer_evidence VALUES ('evidence-1', ?, 'org-amber-pine', 'draft-1', 'Synthetic evidence', 1)")
          .run(id);
        db.prepare("INSERT INTO offer_evidence VALUES ('evidence-2', ?, 'org-amber-pine', 'draft-api', 'Synthetic evidence', 1)")
          .run(id);
      });
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session }, asSupplier = { cookie: supplier.session };
    assert.equal((await server.post(`/limits/${reference}/publish`, {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 201);

    const casePath = `/supplier/cases/${reference}`;
    const portal = `/workspace/supplier/${reference}/draft-1`;
    const ownOffers = await server.get(`${casePath}/offers`, asSupplier);
    assert.equal(ownOffers.status, 200);
    const ownBody = await ownOffers.text();
    assert.match(ownBody, new RegExp(`PRIVATE-${reference}`));
    assert.doesNotMatch(ownBody, /OTHER-SUPPLIER-PRIVATE|PARTITION-B-SYNTHETIC/);
    const offerPage = await server.get(portal, asSupplier);
    assert.equal(offerPage.status, 200);
    const contentHash = /name="content_hash" value="([^"]+)"/.exec(await offerPage.text())?.[1];
    assert.ok(contentHash);
    assert.equal((await server.get(`/workspace/supplier/${reference}/draft-2`, asSupplier)).status, 404);
    assert.equal((await server.post(`${portal}/sign`, { version: "draft-1", content_hash: contentHash }, asSupplier)).status, 303);
    assert.equal((await server.post(`${portal}/submit`, {
      action_id: "partitioned-portal-action", version: "draft-1", content_hash: contentHash,
      sme_status: "yes", evidence_id: "evidence-1",
    }, asSupplier)).status, 303);
    const apiSubmission = await server.post(`${casePath}/offers`, {
      action_id: "partitioned-api-action", action: "submit", offer_version: "draft-api", signed_version: "draft-api",
      evidence_ids: "evidence-2", amount_eur: "120", confidential_content: "API-SUPPLIER-OFFER",
    }, asSupplier);
    assert.equal(apiSubmission.status, 201);
    assert.equal((await apiSubmission.json()).accepted, true);
    const confirmation = await server.get(`${casePath}/sme?action_id=partitioned-portal-action`, asSupplier);
    assert.equal(confirmation.status, 200);
    assert.equal((await confirmation.json()).status, "yes");
    const smeBody = { action_id: "partitioned-other-action", status: "unknown" };
    assert.equal((await server.post(`${casePath}/sme`, smeBody, asSupplier)).status, 201);
    assert.equal((await server.get(`${casePath}/sme?action_id=partitioned-other-action`, asSupplier)).status, 200);

    const paths = [
      ["GET", `${casePath}/offers`], ["POST", `${casePath}/offers`],
      ["GET", `${casePath}/sme?action_id=partitioned-other-action`], ["POST", `${casePath}/sme`],
      ["GET", portal], ["POST", `${portal}/sign`], ["POST", `${portal}/submit`],
    ];
    const request = (method, path, headers) => method === "GET" ? server.get(path, headers) : server.post(path, {}, headers);
    for (const [method, path] of paths) {
      assert.equal((await request(method, path.replaceAll(reference, other), asSupplier)).status, 403, path);
      assert.equal((await request(method, path, asOfficer)).status, 403, path);
    }
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, "org-amber-pine"));
    for (const [method, path] of paths) assert.equal((await request(method, path, asSupplier)).status, 403, path);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(reference));
    assert.equal((await server.post(`/admin/accounts/${oid.supplier}/case-assignments`, {
      case: reference, action: "revoke",
    }, asAdmin)).status, 303);
    for (const [method, path] of paths) assert.equal((await request(method, path, asSupplier)).status, 403, path);
    assert.ok(await server.store.run((db) => db.prepare(
      "SELECT 1 FROM access_events WHERE case_id = ? AND organisation = 'org-amber-pine' AND action = 'view-offers'").get(reference)));
    assert.equal(await server.casePartitions.store(server.store, reference).run((db) => db.prepare(
      "SELECT COUNT(*) AS n FROM access_events WHERE case_id = ?").get(reference).n), 0);
  } finally { await server.stop(); }
});

test("partitioned evidence delivery resolves opaque IDs only inside assigned cases", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.store.run((db) => {
      for (const id of [reference, other]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(id);
      }
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: other, action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session }, asReviewer = { cookie: reviewer.session }, asAuditor = { cookie: auditor.session };
    const register = (id) => ({
      case: id, applicant: "org-amber-pine", kind: "written-response", received_on: "2026-01-02",
      review_reference: `REVIEW-${id}`, contested_decision: "Synthetic decision",
    });
    const otherResponse = await server.post("/evidence-delivery/requests", register(other), asOfficer);
    assert.equal(otherResponse.status, 201);
    const otherId = (await otherResponse.json()).request_id;
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: other, action: "revoke",
    }, asAdmin)).status, 303);
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, "org-amber-pine"));
    const nonmember = await server.post("/evidence-delivery/requests", register(reference), asOfficer);
    assert.equal(nonmember.status, 400);
    assert.equal((await nonmember.json()).status, "applicant-not-in-case");
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run(reference, "org-amber-pine"));
    const created = await server.post("/evidence-delivery/requests", register(reference), asOfficer);
    assert.equal(created.status, 201);
    const requestId = (await created.json()).request_id;
    const requestPath = `/evidence-delivery/requests/${requestId}`;
    assert.equal((await server.post("/evidence-delivery/requests", register(other), asOfficer)).status, 403);
    assert.equal((await server.post("/evidence-delivery/requests", register(reference), asReviewer)).status, 403);
    const foreign = await server.get(`/evidence-delivery/requests/${otherId}`, asOfficer);
    const unknown = await server.get("/evidence-delivery/requests/00000000-0000-4000-8000-000000000000", asOfficer);
    assert.equal(foreign.status, 403);
    assert.equal(unknown.status, 403);
    assert.equal(await foreign.text(), await unknown.text());
    assert.equal((await server.get(`/evidence-delivery/requests?case=${other}`, asOfficer)).status, 403);
    assert.equal((await server.get("/evidence-delivery/requests?as_of=invalid", asOfficer)).status, 400);
    assert.equal((await server.get(`/evidence-delivery/requests?case=${reference}&as_of=invalid`, asOfficer)).status, 400);
    const listing = await server.get("/evidence-delivery/requests", asOfficer);
    assert.equal(listing.status, 200);
    assert.deepEqual((await listing.json()).requests.map((item) => item.request_id), [requestId]);
    assert.equal((await server.get(requestPath, asOfficer)).status, 200);
    assert.equal((await server.post(`${requestPath}/packages`, {}, asReviewer)).status, 403);
    for (const [source, tender] of [["offer_versions", other], ["unknown_source", reference]]) {
      const historical = await server.post(`${requestPath}/packages`, {}, asOfficer);
      assert.equal(historical.status, 201);
      const historicalId = (await historical.json()).package_id;
      await server.casePartitions.store(server.store, reference).run((db) => {
        const pack = db.prepare("SELECT * FROM evidence_delivery_packages WHERE package_id = ?").get(historicalId);
        const items = [...JSON.parse(pack.items_json), {
          item_id: `${source}:org-amber-pine:other-offer`, source,
          supplier_scope: "org-amber-pine", confidentiality: "supplier-confidential",
          record: { tender_id: tender, content: "OTHER-CASE-PRIVATE-MARKER" },
        }].sort((a, b) => a.item_id.localeCompare(b.item_id));
        const hash = (value) => createHash("sha256").update(canonical(value)).digest("hex");
        const manifest = JSON.parse(pack.manifest_json);
        manifest.items = items.map(({ record, ...item }) => ({ ...item, sha256: hash(record) }));
        manifest.renditions["review-body"].sha256 = hash(items);
        manifest.renditions.party.sha256 = hash(items.filter((item) =>
          item.supplier_scope === null || item.supplier_scope === "org-amber-pine"));
        db.prepare(`UPDATE evidence_delivery_packages SET manifest_json = ?, manifest_hash = ?, items_json = ?, status = 'released'
          WHERE package_id = ?`).run(JSON.stringify(manifest), hash(manifest), JSON.stringify(items), historicalId);
        db.prepare("UPDATE evidence_delivery_requests SET released_package_id = ? WHERE request_id = ?").run(historicalId, requestId);
      });
      const historicalExport = await server.get(`/evidence-delivery/packages/${historicalId}/export?rendition=party`, asOfficer);
      assert.equal(historicalExport.status, 409);
      assert.doesNotMatch(await historicalExport.text(), /OTHER-CASE-PRIVATE-MARKER/);
    }
    const assembled = await server.post(`${requestPath}/packages`, {}, asOfficer);
    assert.equal(assembled.status, 201);
    const pack = await assembled.json();
    const packagePath = `/evidence-delivery/packages/${pack.package_id}`;
    const approval = { decision: "approved", manifest_hash: pack.manifest_hash, note: "Synthetic release" };
    assert.equal((await server.post(`${packagePath}/decision`, approval, asOfficer)).status, 403);
    assert.equal((await server.post(`${packagePath}/decision`, approval, asReviewer)).status, 200);
    assert.equal((await server.get(`${packagePath}/export?rendition=party`, asOfficer)).status, 200);
    assert.equal((await server.post(`${requestPath}/delivery`, {
      delivered_on: "2026-01-03", channel_reference: "SYNTHETIC-CHANNEL",
    }, asOfficer)).status, 201);
    const audit = await server.get(`${requestPath}/audit`, asAuditor);
    assert.equal(audit.status, 200);
    assert.equal((await audit.json()).chain_verified, true);
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get(requestPath, asOfficer)).status, 403);
    assert.equal((await server.post(`${requestPath}/packages`, {}, asOfficer)).status, 403);
    assert.equal((await server.post(`${packagePath}/decision`, approval, asReviewer)).status, 403);
    assert.equal((await server.get(`${packagePath}/export?rendition=party`, asOfficer)).status, 403);
    assert.equal((await server.get(`${requestPath}/audit`, asAuditor)).status, 403);
    assert.deepEqual((await (await server.get("/evidence-delivery/requests", asOfficer)).json()).requests, []);
  } finally { await server.stop(); }
});

test("Entra partitioned clarifications use shared membership and current case grants", async () => {
  const server = await startWithCasePartitions();
  const reference = "PARTITION-A-SYNTHETIC";
  const other = "PARTITION-B-SYNTHETIC";
  try {
    await server.casePartitions.store(server.store, reference).run((db) =>
      db.prepare("INSERT INTO case_limit_configuration VALUES (?, ?)").run(reference, "policy-limits-v3"));
    await server.casePartitions.store(server.store, other).run((db) => db.prepare(`INSERT INTO supplier_questions
      (id, case_reference, organisation, actor, text, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .run("other-question", other, "org-other", "synthetic", "Other case question", new Date().toISOString()));
    await server.store.run((db) => {
      for (const organisation of ["org-amber-pine", "org-other"]) {
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, organisation);
      }
    });
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.stranger, "Supplier.Representative", "org-other"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const otherSupplier = await signIn(server, oid.stranger, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session }, asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session }, asOtherSupplier = { cookie: otherSupplier.session };
    assert.equal((await server.post(`/limits/${reference}/publish`, {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 201);
    const supplierRoutes = [
      ["GET", "/supplier/cases/{case}/questions"],
      ["GET", "/supplier/cases/{case}/clarifications"],
      ["POST", "/supplier/cases/{case}/questions"],
    ];
    const officerRoutes = [
      ["GET", "/cases/{case}/clarifications"],
      ["GET", "/cases/{case}/clarification-agent"],
      ["POST", "/cases/{case}/clarification-clearances"],
      ["POST", "/cases/{case}/clarifications"],
    ];
    const auditRoute = ["GET", "/audit/clarifications/{case}"];
    const request = (id, [method, pattern], headers, body = {}) => {
      const path = pattern.replaceAll("{case}", id);
      return method === "GET" ? server.get(path, headers) : server.post(path, body, headers);
    };
    for (const route of supplierRoutes) {
      assert.equal((await request(other, route, asSupplier)).status, 403, route[1]);
      assert.equal((await request(reference, route, asOfficer)).status, 403, route[1]);
    }
    for (const route of officerRoutes) {
      assert.equal((await request(other, route, asOfficer)).status, 403, route[1]);
      assert.equal((await request(reference, route, asSupplier)).status, 403, route[1]);
    }
    const questionResponse = await request(reference, supplierRoutes[2], asSupplier, { text: "Private delivery question" });
    assert.equal(questionResponse.status, 201);
    const { question_id } = await questionResponse.json();
    assert.match(await (await request(reference, supplierRoutes[0], asSupplier)).text(), /Private delivery question/);
    assert.doesNotMatch(await (await request(reference, supplierRoutes[0], asOtherSupplier)).text(), /Private delivery question/);
    assert.match(await (await request(reference, officerRoutes[0], asOfficer)).text(), /Private delivery question/);
    assert.equal((await request(reference, officerRoutes[1], asOfficer)).status, 200);
    assert.equal((await server.post(`/cases/${reference}/clarification-agent`, { operation: "draft" }, asOfficer)).status, 409);
    const review = { question_id, clarification: "Delivery in ten days", case_limits_version: "case-limits-v1" };
    assert.equal((await request(reference, officerRoutes[2], asOfficer, {
      ...review, question_id: "other-question", confirm_review: "yes",
    })).status, 409);
    assert.equal((await request(reference, officerRoutes[2], asOfficer, { ...review, confirm_review: "yes" })).status, 201);
    assert.equal((await request(reference, officerRoutes[3], asOfficer, review)).status, 201);
    for (const headers of [asSupplier, asOtherSupplier]) {
      const response = await request(reference, supplierRoutes[1], headers);
      assert.equal(response.status, 200);
      assert.match(await response.text(), /Delivery in ten days/);
    }
    const audit = await request(reference, auditRoute, asAuditor);
    assert.equal(audit.status, 200);
    const evidence = await audit.json();
    assert.doesNotMatch(JSON.stringify(evidence), /Other case question/);
    assert.deepEqual(evidence.recipients.map((item) => item.organisation).sort(), ["org-amber-pine", "org-other"]);
    assert.equal((await request(other, auditRoute, asAuditor)).status, 403);
    assert.equal((await request(reference, auditRoute, asOfficer)).status, 403);
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run(reference, "org-other"));
    assert.equal((await request(reference, supplierRoutes[1], asOtherSupplier)).status, 403);
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: reference, action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const route of supplierRoutes) assert.equal((await request(reference, route, asSupplier)).status, 403, route[1]);
    for (const route of officerRoutes) assert.equal((await request(reference, route, asOfficer)).status, 403, route[1]);
    assert.equal((await request(reference, auditRoute, asAuditor)).status, 403);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM supplier_questions WHERE case_reference = ?")
      .get(reference).n), 0);
  } finally { await server.stop(); }
});

test("Entra review-application reads use only the assigned case partition", async () => {
  const server = await startWithCasePartitions();
  try {
    for (const reference of ["PARTITION-A-SYNTHETIC", "PARTITION-B-SYNTHETIC"]) {
      await server.casePartitions.store(server.store, reference).run((db) => db.prepare(
        `INSERT INTO review_application_coverage_events
         (case_reference, challengeable, complete, actor, recorded_at) VALUES (?, 'yes', 'yes', 'synthetic', ?)`,
      ).run(reference, new Date().toISOString()));
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "PARTITION-A-SYNTHETIC", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    for (const route of ["/review-applications", "/review-applications/page"]) {
      const read = await server.get(`${route}?case=PARTITION-A-SYNTHETIC`, asOfficer);
      assert.equal(read.status, 200);
      const body = await read.text();
      assert.match(body, /PARTITION-A-SYNTHETIC/);
      assert.doesNotMatch(body, /PARTITION-B-SYNTHETIC/);
      assert.equal((await server.get(`${route}?case=PARTITION-B-SYNTHETIC`, asOfficer)).status, 403);
      assert.equal((await server.get(`${route}?case=PARTITION-A-SYNTHETIC`, asStaff)).status, 403);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "PARTITION-A-SYNTHETIC", action: "revoke",
    }, asAdmin)).status, 303);
    for (const route of ["/review-applications", "/review-applications/page"]) {
      assert.equal((await server.get(`${route}?case=PARTITION-A-SYNTHETIC`, asOfficer)).status, 403);
    }
  } finally { await server.stop(); }
});

test("Entra review-application writes authorize the submitted case before routing", async () => {
  const server = await startWithCasePartitions();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "PARTITION-A-SYNTHETIC", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asStaff = { cookie: staff.session };
    const otherId = "20000000-0000-4000-8000-000000000001";
    await server.casePartitions.store(server.store, "PARTITION-B-SYNTHETIC").run((db) => db.prepare(
      `INSERT INTO review_application_events
       (id, case_reference, review_reference, filed_on, applicant_role, decision, status, outcome,
        evidence_request_ids_json, actor, recorded_at, action)
       VALUES (?, 'PARTITION-B-SYNTHETIC', 'B-REVIEW', '2026-01-01', 'supplier', 'award',
         'pending', 'pending', '[]', 'synthetic', ?, 'created')`,
    ).run(otherId, new Date().toISOString()));
    const body = {
      case: "PARTITION-A-SYNTHETIC", review_reference: "A-REVIEW", filed_on: "2026-01-01",
      applicant_role: "supplier", decision: "award", status: "pending", outcome: "pending",
    };
    const create = await server.post("/review-applications", body, asOfficer);
    assert.equal(create.status, 201);
    const { id } = await create.json();
    assert.equal((await server.post(`/review-applications/${id}`, { ...body, status: "resolved", outcome: "upheld" }, asOfficer)).status, 200);
    assert.equal((await server.post("/review-applications/coverage", {
      case: body.case, challengeable: "yes", complete: "yes",
    }, asOfficer)).status, 200);
    const register = await (await server.get(`/review-applications?case=${body.case}`, asOfficer)).json();
    assert.equal(register.applications[0].outcome, "upheld");
    assert.equal(register.coverage[0].complete, "yes");
    assert.equal((await server.post(`/review-applications/${otherId}`, body, asOfficer)).status, 404);
    for (const path of ["/review-applications", `/review-applications/${id}`, "/review-applications/coverage"]) {
      assert.equal((await server.post(path, { ...body, case: "PARTITION-B-SYNTHETIC" }, asOfficer)).status, 403);
      assert.equal((await server.post(path, body, asStaff)).status, 403);
    }
    const conflictingCases = new URLSearchParams({ ...body, case: "PARTITION-B-SYNTHETIC" });
    conflictingCases.append("case", body.case);
    assert.equal((await server.post("/review-applications", conflictingCases, asOfficer)).status, 403);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT COUNT(*) AS n FROM review_application_events WHERE case_reference IN (?, ?)",
    ).get(body.case, "PARTITION-B-SYNTHETIC").n), 0);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: body.case, action: "revoke",
    }, asAdmin)).status, 303);
    for (const path of ["/review-applications", `/review-applications/${id}`, "/review-applications/coverage"]) {
      assert.equal((await server.post(path, body, asOfficer)).status, 403);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: body.case, action: "grant",
    }, asAdmin)).status, 303);
    assert.equal(await server.store.run((db) => server.casePartitions.release(db, body.case)), true);
    assert.equal((await server.post("/review-applications", body, asOfficer)).status, 409);
  } finally { await server.stop(); }
});

test("Entra effort routes use shared case and supplier authority before partition access", async () => {
  const previous = process.env.OBSERVED_EFFORT_ENABLED;
  process.env.OBSERVED_EFFORT_ENABLED = "true";
  const server = await startWithCasePartitions();
  try {
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run("PARTITION-A-SYNTHETIC", "org-amber-pine"));
    await server.casePartitions.store(server.store, "PARTITION-A-SYNTHETIC").run((db) => db.prepare(
      `INSERT INTO observed_effort
       (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
       VALUES ('33333333-3333-4333-8333-333333333333', 'PARTITION-A-SYNTHETIC', 'buyer', 'synthetic',
         'case-review', 10, '2020-01-01T00:00:00.000Z')`,
    ).run());
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.stranger, "Procurement.Staff", "org-north"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "PARTITION-A-SYNTHETIC", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session }, asSupplier = { cookie: supplier.session }, asStaff = { cookie: staff.session };
    const report = (reference, subject) => ({
      case: reference, subject, hours: "1.5", kind: "measured", activity: "synthetic review",
    });
    const observation = (reference, supplierSide = false) => ({
      case: reference, event_id: supplierSide ? "22222222-2222-4222-8222-222222222222" : "11111111-1111-4111-8111-111111111111",
      activity: supplierSide ? "response-preparation" : "case-review", active_seconds: "30",
      ...(supplierSide ? { response_reference: "synthetic-response" } : {}),
    });
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "buyer"), asOfficer)).status, 201);
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "org-amber-pine"), asSupplier)).status, 201);
    assert.equal((await server.post("/measurement/observed-effort", {
      ...observation("PARTITION-A-SYNTHETIC"), event_id: "33333333-3333-4333-8333-333333333333",
    }, asOfficer)).status, 409);
    assert.equal((await server.post("/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC"), asOfficer)).status, 201);
    assert.equal((await server.post("/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC", true), asSupplier)).status, 201);
    const read = await server.get("/measurement/effort?case=PARTITION-A-SYNTHETIC", asOfficer);
    assert.equal(read.status, 200);
    const evidence = await read.json();
    assert.equal(evidence.reports.length, 2);
    assert.equal(evidence.observed.length, 2);
    assert.equal((await server.get("/measurement/effort?case=PARTITION-B-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.get("/measurement/effort?case=PARTITION-A-SYNTHETIC", asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "org-other"), asSupplier)).status, 403);
    for (const [path, own, other] of [
      ["/measurement/effort", report("PARTITION-A-SYNTHETIC", "buyer"), report("PARTITION-B-SYNTHETIC", "buyer")],
      ["/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC"), observation("PARTITION-B-SYNTHETIC")],
    ]) {
      assert.equal((await server.post(path, other, asOfficer)).status, 403);
      assert.equal((await server.post(path, own, asStaff)).status, 403);
    }
    await server.store.run((db) => db.prepare("DELETE FROM offer_supplier_memberships WHERE tender_id = ? AND supplier_org = ?")
      .run("PARTITION-A-SYNTHETIC", "org-amber-pine"));
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "org-amber-pine"), asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC", true), asSupplier)).status, 403);
    await server.store.run((db) => db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)")
      .run("PARTITION-A-SYNTHETIC", "org-amber-pine"));
    for (const subject of [oid.officer, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "PARTITION-A-SYNTHETIC", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get("/measurement/effort?case=PARTITION-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "buyer"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("PARTITION-A-SYNTHETIC", "org-amber-pine"), asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("PARTITION-A-SYNTHETIC", true), asSupplier)).status, 403);
    assert.equal(await server.store.run((db) => db.prepare("SELECT COUNT(*) AS n FROM effort_reports WHERE case_reference = ?")
      .get("PARTITION-A-SYNTHETIC").n), 0);
  } finally {
    if (previous === undefined) delete process.env.OBSERVED_EFFORT_ENABLED;
    else process.env.OBSERVED_EFFORT_ENABLED = previous;
    await server.stop();
  }
});

test("Entra effort routes fail closed when historical keys cannot be shredded", async () => {
  const server = await startWithCasePartitions(createOfficerServer, false);
  try {
    await server.casePartitions.store(server.store, "PARTITION-A-SYNTHETIC").run((db) => db.prepare(`INSERT INTO observed_effort
      (id, case_reference, subject, actor, activity, active_seconds, recorded_at)
      VALUES ('expired-event', 'PARTITION-A-SYNTHETIC', 'buyer', 'synthetic', 'case-review', 10, '2020-01-01T00:00:00.000Z')`).run());
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "PARTITION-A-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const response = await server.get("/measurement/effort?case=PARTITION-A-SYNTHETIC", { cookie: officer.session });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).status, "observed-effort-retention-unavailable");
    assert.equal(await server.casePartitions.store(server.store, "PARTITION-A-SYNTHETIC")
      .run((db) => db.prepare("SELECT COUNT(*) AS n FROM observed_effort").get().n), 1);
  } finally { await server.stop(); }
});

test("partitioned Entra answers wait for shared privacy-audit completion", async () => {
  const settings = { ...entraEnv(), PRIVACY_AUDIT_ENABLED: "true", PRIVACY_AUDIT_HMAC_KEY: "ab".repeat(32) };
  const previous = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
  let createAuditedServer;
  try {
    Object.assign(process.env, settings);
    ({ createOfficerServer: createAuditedServer } = await import("../../src/officer-workspace/server.ts?partition-privacy-test"));
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const server = await startWithCasePartitions(createAuditedServer);
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "PARTITION-A-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    assert.equal((await server.get("/cases/PARTITION-A-SYNTHETIC", asOfficer)).status, 200);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT status_code FROM privacy_access_events ORDER BY id DESC LIMIT 1").get().status_code), 200);
    assert.equal((await server.get("/workspace/officer", asOfficer)).status, 200);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT status_code FROM privacy_access_events ORDER BY id DESC LIMIT 1").get().status_code), 200);
    assert.equal((await server.get("/cases/PARTITION-B-SYNTHETIC", asOfficer)).status, 403);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT status_code FROM privacy_access_events ORDER BY id DESC LIMIT 1").get().status_code), 403);

    await server.store.run((db) => db.exec(`CREATE TRIGGER reject_privacy_completion
      BEFORE UPDATE ON privacy_access_events BEGIN SELECT RAISE(FAIL, 'synthetic audit failure'); END`));
    assert.equal((await server.get("/workspace/officer", asOfficer)).status, 500);
    const failed = await server.post("/cases/PARTITION-A-SYNTHETIC/edit", {
      version: "PARTITION-A-REQ-V1", quantity: "3",
    }, asOfficer);
    assert.equal(failed.status, 500);
    assert.equal(await server.store.run((db) => db.prepare(
      "SELECT status_code FROM privacy_access_events ORDER BY id DESC LIMIT 1").get().status_code), null);
    await server.store.run((db) => db.exec("DROP TRIGGER reject_privacy_completion"));
    const reopened = await server.get("/workspace/officer/PARTITION-A-SYNTHETIC", asOfficer);
    assert.equal(reopened.status, 200);
    assert.match(await reopened.text(), /PARTITION-A-REQ-V2/);
  } finally {
    await server.stop();
  }
});

test("an auditor can read only assigned case evidence and loses access on revocation", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    for (const reference of ["AUDIT-A-SYNTHETIC", "AUDIT-B-SYNTHETIC"]) {
      assert.equal((await fetch(`${harness}/cases`, {
        method: "POST", redirect: "manual",
        headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reference, need: reference, quantity: "1" }),
      })).status, 303);
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.stranger, role: "Procurement.Auditor", organisation: "org-audit",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.stranger}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "AUDIT-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const auditor = await signIn(server, oid.stranger, ["Procurement.Auditor"]);
    assert.equal(auditor.location, "/audit/cases");
    const asAuditor = { cookie: auditor.session };
    const assigned = await server.get("/audit/cases", asAuditor);
    assert.equal(assigned.status, 200);
    const list = await assigned.text();
    assert.match(list, /AUDIT-A-SYNTHETIC/);
    assert.doesNotMatch(list, /AUDIT-B-SYNTHETIC/);
    const evidence = await server.get("/audit/cases/AUDIT-A-SYNTHETIC", asAuditor);
    assert.equal(evidence.status, 200);
    assert.equal((await evidence.json()).case.creation.reference, "AUDIT-A-SYNTHETIC");
    assert.equal((await server.get("/audit/cases/AUDIT-B-SYNTHETIC", asAuditor)).status, 403);
    assert.equal((await server.get("/cases/AUDIT-A-SYNTHETIC", asAuditor)).status, 403);
    assert.equal((await server.post(assignment, { case: "AUDIT-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/audit/cases/AUDIT-A-SYNTHETIC", asAuditor)).status, 403);
  } finally {
    await server.stop();
  }
});

test("supplier case roles are scoped to the assigned tender and supplier organisation", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, organisation] of [[oid.supplier, "org-amber-pine"], [oid.stranger, "org-unaffiliated"]]) {
      assert.equal((await server.post("/admin/accounts", {
        oid: subject, role: "Supplier.Representative", organisation,
      }, asAdmin)).status, 303);
    }
    const assignment = `/admin/accounts/${oid.supplier}/case-assignments`;
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "SYN-LIMIT-001", action: "grant",
    }, asAdmin)).status, 403);
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "grant" }, asAdmin)).status, 303);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asSupplier = { cookie: supplier.session };
    const list = await server.get("/workspace/supplier", asSupplier);
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.match(html, /SYN-LIMIT-001/);
    assert.doesNotMatch(html, /SYN-LIMIT-002/);
    assert.doesNotMatch(html, /action="\/supplier\/organisation\/sme"/,
      "the Entra workspace does not offer fixture-only actions");
    const offer = await server.get("/workspace/supplier/SYN-LIMIT-001/offer-A-v1", asSupplier);
    assert.equal(offer.status, 200);
    assert.match(await offer.text(), /SYNTHETIC-CONFIDENTIAL-OFFER-A/);
    const offers = await server.get("/supplier/cases/SYN-LIMIT-001/offers", asSupplier);
    assert.equal(offers.status, 200);
    const body = await offers.text();
    assert.match(body, /org-amber-pine/);
    assert.doesNotMatch(body, /SYNTHETIC-CONFIDENTIAL-OFFER-B/);
    assert.equal((await server.get("/workspace/supplier/SYN-LIMIT-002/offer-C-v2", asSupplier)).status, 403);
    assert.equal((await server.post("/workspace/supplier/SYN-LIMIT-001/offer-A-v1/sign", {
      version: "wrong", content_hash: "wrong",
    }, asSupplier)).status, 409);
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/supplier/cases/SYN-LIMIT-001/offers", asSupplier)).status, 403);
    assert.equal((await server.post("/workspace/supplier/SYN-LIMIT-001/offer-A-v1/sign", {
      version: "wrong", content_hash: "wrong",
    }, asSupplier)).status, 403);
  } finally {
    await server.stop();
  }
});

test("assigned suppliers can open and sign configured offers outside fixture tender names", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    for (const reference of ["BID-ALPHA-SYNTHETIC", "BID-BETA-SYNTHETIC"]) {
      assert.equal((await fetch(`${harness}/cases`, {
        method: "POST", redirect: "manual",
        headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reference, need: "Synthetic supplies", quantity: "1" }),
      })).status, 303);
    }
    const db = new DatabaseSync(server.caseDb);
    try {
      for (const reference of ["BID-ALPHA-SYNTHETIC", "BID-BETA-SYNTHETIC"]) {
        db.prepare("INSERT INTO offer_tenders VALUES (?, ?, 0)").run(reference, "2099-12-31T23:59:59.000Z");
        db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, ?)").run(reference, "org-contender");
        db.prepare("INSERT INTO offer_versions VALUES (?, ?, ?, ?, ?, ?, 0)")
          .run(reference, "org-contender", "draft-1", `Offer for ${reference}`, 1000, "draft");
      }
    } finally {
      db.close();
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.supplier, role: "Supplier.Representative", organisation: "org-contender",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.supplier}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "BID-ALPHA-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asSupplier = { cookie: supplier.session };
    const list = await server.get("/workspace/supplier", asSupplier);
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.match(html, /BID-ALPHA-SYNTHETIC/);
    assert.doesNotMatch(html, /BID-BETA-SYNTHETIC/);
    const path = "/workspace/supplier/BID-ALPHA-SYNTHETIC/draft-1";
    const page = await server.get(path, asSupplier);
    assert.equal(page.status, 200);
    const hash = /name="content_hash" value="([^"]+)"/.exec(await page.text())?.[1];
    assert.ok(hash);
    assert.equal((await server.get("/workspace/supplier/BID-BETA-SYNTHETIC/draft-1", asSupplier)).status, 403);
    assert.equal((await server.post(`${path}/sign`, { version: "draft-1", content_hash: hash }, asSupplier)).status, 303);
    assert.equal((await server.post(assignment, { case: "BID-ALPHA-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get(path, asSupplier)).status, 403);
    assert.equal((await server.post(`${path}/sign`, { version: "draft-1", content_hash: hash }, asSupplier)).status, 403);
  } finally {
    await server.stop();
  }
});

test("an assigned supplier can sign and submit only its own offer until revoked", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    assert.equal((await fetch(`${harness}/limits/SYN-LIMIT-001/publish`, {
      method: "POST", redirect: "manual",
      headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
      }),
    })).status, 201);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.supplier, role: "Supplier.Representative", organisation: "org-amber-pine",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.supplier}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "grant" }, asAdmin)).status, 303);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const headers = { cookie: supplier.session };
    const path = "/workspace/supplier/SYN-LIMIT-001/offer-A-v1";
    const page = await server.get(path, headers);
    assert.equal(page.status, 200);
    const contentHash = /name="content_hash" value="([^"]+)"/.exec(await page.text())?.[1];
    assert.ok(contentHash);
    assert.equal((await server.get("/workspace/supplier/SYN-LIMIT-001/offer-B-v1", headers)).status, 404);
    assert.equal((await server.post("/workspace/supplier/SYN-LIMIT-002/offer-C-v2/sign", {}, headers)).status, 403);
    assert.equal((await server.post("/workspace/supplier/SYN-LIMIT-002/offer-C-v2/submit", {}, headers)).status, 403);
    assert.equal((await server.post("/supplier/cases/SYN-LIMIT-002/offers", {}, headers)).status, 403);
    assert.equal((await server.post(`${path}/sign`, { version: "offer-A-v1", content_hash: contentHash }, headers)).status, 303);
    const submission = new URLSearchParams([
      ["action_id", "entra-offer-action-001"], ["version", "offer-A-v1"], ["content_hash", contentHash],
      ["sme_status", "unknown"], ["evidence_id", "evidence-A-v1-spec"], ["evidence_id", "evidence-A-v1-price"],
    ]);
    const sent = await server.post(`${path}/submit`, submission, headers);
    assert.equal(sent.status, 303);
    const outcome = await server.get(sent.headers.get("location"), headers);
    assert.equal(outcome.status, 200);
    assert.match(await outcome.text(), /Vastu võetud|Accepted/);
    assert.equal((await server.post("/supplier/cases/SYN-LIMIT-001/offers", {}, headers)).status, 400);
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get(path, headers)).status, 403);
    for (const route of [`${path}/sign`, `${path}/submit`, "/supplier/cases/SYN-LIMIT-001/offers"]) {
      assert.equal((await server.post(route, submission, headers)).status, 403, route);
    }
  } finally {
    await server.stop();
  }
});

test("a newly created case requires an explicit assignment before its creator can open it", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    const created = await server.post("/cases", {
      reference: "NEW-CASE-SYNTHETIC", need: "Synthetic supplies", quantity: "2",
    }, asOfficer);
    assert.equal(created.status, 303);
    assert.equal(created.headers.get("location"), "/cases?assignment=pending");
    assert.equal((await server.get("/cases/NEW-CASE-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "NEW-CASE-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/NEW-CASE-SYNTHETIC", asOfficer)).status, 200);
  } finally {
    await server.stop();
  }
});

test("requirement and notice routes check the case assignment on every request", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    for (const reference of ["ROUTE-A-SYNTHETIC", "ROUTE-B-SYNTHETIC"]) {
      assert.equal((await fetch(`${harness}/cases`, {
        method: "POST", redirect: "manual",
        headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reference, need: reference, quantity: "1" }),
      })).status, 303);
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "ROUTE-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    const routes = [
      ["GET", "requirements-agent", undefined, 200],
      ["POST", "requirements-agent/propose", { context: "invalid" }, 400],
      ...["approve", "reject", "apply"].map((action) => ["POST", `requirements-agent/${action}`, { run_id: "missing" }, 404]),
      ["POST", "notice/edit", { version: "0", title: "Synthetic", context: "missing" }, 303],
      ["POST", "notice/validate", { version: "wrong" }, 409],
      ["POST", "notice/publish", { version: "wrong" }, 409],
    ];
    const request = (reference, [method, suffix, body]) => method === "GET"
      ? server.get(`/cases/${reference}/${suffix}`, asOfficer)
      : server.post(`/cases/${reference}/${suffix}`, body, asOfficer);
    for (const route of routes) {
      assert.equal((await request("ROUTE-A-SYNTHETIC", route)).status, route[3], route[1]);
      assert.equal((await request("ROUTE-B-SYNTHETIC", route)).status, 403, route[1]);
    }
    assert.equal((await server.post(assignment, { case: "ROUTE-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    for (const route of routes) {
      assert.equal((await request("ROUTE-A-SYNTHETIC", route)).status, 403, route[1]);
    }
  } finally {
    await server.stop();
  }
});

test("case assignments can be revoked while an account is disabled", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    assert.equal((await fetch(`${harness}/cases`, {
      method: "POST", redirect: "manual",
      headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ reference: "DISABLED-SYNTHETIC", need: "Synthetic", quantity: "1" }),
    })).status, 303);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "DISABLED-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    const initial = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal((await server.get("/cases/DISABLED-SYNTHETIC", { cookie: initial.session })).status, 200);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/disable`, {}, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/DISABLED-SYNTHETIC", { cookie: initial.session })).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/enable`, {}, asAdmin)).status, 303);
    const restored = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal((await server.get("/cases/DISABLED-SYNTHETIC", { cookie: restored.session })).status, 200);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/disable`, {}, asAdmin)).status, 303);
    assert.equal((await server.post(assignment, { case: "DISABLED-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/enable`, {}, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal((await server.get("/cases/DISABLED-SYNTHETIC", { cookie: officer.session })).status, 403);
  } finally {
    await server.stop();
  }
});

test("institution administrators assign roles only within their own organisation and cases", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.institution, "Institution.Administrator", "org-north"],
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.stranger, "Procurement.Officer", "org-south"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
    }
    const north = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const south = await signIn(server, oid.stranger, ["Procurement.Officer"]);
    for (const [session, reference] of [[north.session, "NORTH-SYNTHETIC"], [south.session, "SOUTH-SYNTHETIC"]]) {
      assert.equal((await server.post("/cases", { reference, need: reference, quantity: "1" }, { cookie: session })).status, 303);
    }
    const institution = await signIn(server, oid.institution, ["Institution.Administrator"], { amr: ["mfa"] });
    assert.equal(institution.location, "/admin/institution");
    const asInstitution = { cookie: institution.session };
    const page = await server.get("/admin/institution", asInstitution);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, new RegExp(oid.officer));
    assert.doesNotMatch(html, new RegExp(oid.stranger));
    const northAssignment = `/admin/institution/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.get("/cases/NORTH-SYNTHETIC", asInstitution)).status, 403);
    assert.equal((await server.post(northAssignment, { case: "SOUTH-SYNTHETIC", action: "grant" }, asInstitution)).status, 403);
    assert.equal((await server.post(`/admin/institution/accounts/${oid.stranger}/case-assignments`, {
      case: "NORTH-SYNTHETIC", action: "grant",
    }, asInstitution)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "NORTH-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 403);
    assert.equal((await server.post(northAssignment, { case: "NORTH-SYNTHETIC", action: "grant" }, asInstitution)).status, 303);
    assert.equal((await server.get("/cases/NORTH-SYNTHETIC", { cookie: north.session })).status, 200);
    assert.equal((await server.post(northAssignment, { case: "NORTH-SYNTHETIC", action: "revoke" }, asInstitution)).status, 303);
    assert.equal((await server.get("/cases/NORTH-SYNTHETIC", { cookie: north.session })).status, 403);
  } finally {
    await server.stop();
  }
});

test("case assignments and revocations survive a workspace restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "entra-case-roles-"));
  const env = { ...entraEnv(), CASE_DB: join(directory, "cases.sqlite") };
  let server = await start(env);
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asOfficer = { cookie: officer.session };
    assert.equal((await server.post("/cases", {
      reference: "PERSIST-SYNTHETIC", need: "Synthetic", quantity: "1",
    }, asOfficer)).status, 303);
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "PERSIST-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    await server.stop();
    server = await start(env);
    assert.equal((await server.get("/cases/PERSIST-SYNTHETIC", asOfficer)).status, 200);
    assert.equal((await server.post(assignment, { case: "PERSIST-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    await server.stop();
    server = await start(env);
    assert.equal((await server.get("/cases/PERSIST-SYNTHETIC", asOfficer)).status, 403);
  } finally {
    await server.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("legacy reprovisioning and case revocation survive repeated checkpoint initialization", async () => {
  const { openCheckpointWorkspace } = await import("../../src/storage/checkpoint.ts");
  const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
  const { resolveAuthConfig } = await import("../../src/identity/config.ts");
  const { createOfficerServer } = await import("../../src/officer-workspace/server.ts");
  const directory = await mkdtemp(join(tmpdir(), "entra-checkpoint-"));
  const database = join(directory, "seed.sqlite");
  const db = new DatabaseSync(database);
  initializeWorkspace(db);
  const now = new Date().toISOString();
  const oldSession = "checkpoint-legacy-session";
  db.prepare("INSERT INTO auth_accounts VALUES (?, ?, ?, 'active', 'legacy', ?, ?, NULL, NULL)")
    .run(oid.officer, "officer-case-001", "Procurement.Officer", now, now);
  db.prepare("INSERT INTO auth_sessions VALUES (?, ?, ?, ?, 0, ?, ?, ?, NULL)")
    .run(createHash("sha256").update(oldSession).digest("hex"), oid.officer, "officer-case-001", "Procurement.Officer",
      now, now, new Date(Date.now() + 3600000).toISOString());
  db.close();
  let state = { version: 1, bytes: await readFile(database) };
  const store = await openCheckpointWorkspace({
    async load() { return { ...state }; },
    async compareExchange(expected, bytes) {
      if (state.version !== expected) throw new Error("Checkpoint conflict");
      state = { version: state.version + 1, bytes };
    },
    async close() {},
  }, initializeWorkspace);
  const listener = createOfficerServer(store, undefined, { auth: resolveAuthConfig(entraEnv(), false), keyRequired: false });
  await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${listener.address().port}`;
  const server = {
    get: (path, headers = {}) => fetch(base + path, { redirect: "manual", headers }),
    post: (path, body, headers = {}) => fetch(base + path, {
      method: "POST", redirect: "manual", body: new URLSearchParams(body),
      headers: { "content-type": "application/x-www-form-urlencoded", origin: publicBaseUrl, ...headers },
    }),
  };
  try {
    assert.equal((await server.get("/cases", { cookie: `${SESSION}=${oldSession}` })).status, 303);
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/enable`, {}, asAdmin)).status, 409);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-checkpoint",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal(officer.response.status, 303);
    const asOfficer = { cookie: officer.session };
    assert.equal((await server.post("/cases", {
      reference: "CHECKPOINT-SYNTHETIC", need: "Synthetic checkpoint", quantity: "1",
    }, asOfficer)).status, 303);
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "CHECKPOINT-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/CHECKPOINT-SYNTHETIC", asOfficer)).status, 200);
    assert.equal((await server.get("/cases/CHECKPOINT-SYNTHETIC", asOfficer)).status, 200);
    assert.equal((await server.post(assignment, { case: "CHECKPOINT-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/CHECKPOINT-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.get("/cases", { cookie: `${SESSION}=${oldSession}` })).status, 303);
  } finally {
    listener.closeAllConnections();
    await new Promise((resolve) => listener.close(resolve));
    await store.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("reviewers and staff can read assigned cases but cannot edit or approve them", async () => {
  const server = await start({ ...entraEnv(), HARNESS_PORT: "0" });
  try {
    const harness = `http://127.0.0.1:${server.started.harness_port}`;
    for (const reference of ["REVIEW-A-SYNTHETIC", "REVIEW-B-SYNTHETIC"]) {
      assert.equal((await fetch(`${harness}/cases`, {
        method: "POST", redirect: "manual",
        headers: { cookie: "mock_session=officer-case-001", "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reference, need: reference, quantity: "1" }),
      })).status, 303);
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.stranger, "Procurement.Reviewer"], [oid.supplier, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-review" }, asAdmin)).status, 303);
      const assignment = `/admin/accounts/${subject}/case-assignments`;
      assert.equal((await server.post(assignment, {
        case: "REVIEW-A-SYNTHETIC", action: "grant", role: "Procurement.Officer",
      }, asAdmin)).status, 303);
      const user = await signIn(server, subject, [role]);
      const headers = { cookie: user.session, "x-role": "Procurement.Officer" };
      assert.equal((await server.get("/cases/REVIEW-A-SYNTHETIC", headers)).status, 200);
      assert.equal((await server.get("/cases/REVIEW-B-SYNTHETIC", headers)).status, 403);
      assert.equal((await server.get("/audit/cases/REVIEW-A-SYNTHETIC", headers)).status, 403);
      for (const action of ["edit", "approve", "notice/publish", "requirements-agent/approve"]) {
        assert.equal((await server.post(`/cases/REVIEW-A-SYNTHETIC/${action}`, {}, headers)).status, 403, `${role}: ${action}`);
      }
      assert.equal((await server.post(assignment, { case: "REVIEW-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
      assert.equal((await server.get("/cases/REVIEW-A-SYNTHETIC", headers)).status, 403);
    }
  } finally {
    await server.stop();
  }
});

test("case limits use Entra roles, supplier membership and current assignments", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session };
    const officerRoutes = [
      ["GET", "/limits/{case}", undefined, 200],
      ["GET", "/cases/{case}/limits", undefined, 200],
      ["POST", "/limits/{case}/publish", {
        policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
      }, 201],
      ["POST", "/limits/{case}/actions", {
        action: "record-value-commitment", value_eur: "80000", case_limits_version: "case-limits-v1",
      }, 200],
      ["POST", "/limits/{case}/amendments", {
        policy_version: "policy-limits-v3", maximum_total_value_eur: "80000", maximum_negotiation_adjustment_eur: "10000",
        case_limits_version: "case-limits-v1", reason: "Synthetic narrowing",
      }, 201],
    ];
    const request = (reference, [method, pattern, body], headers) => {
      const path = pattern.replaceAll("{case}", reference);
      return method === "GET" ? server.get(path, headers) : server.post(path, body, headers);
    };
    for (const route of officerRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asOfficer)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, route[3], route[1]);
    }
    const auditRoute = ["GET", "/audit/cases/{case}"];
    assert.equal((await request("SYN-LIMIT-001", auditRoute, asAuditor)).status, 200);
    assert.equal((await request("SYN-LIMIT-002", auditRoute, asAuditor)).status, 403);
    assert.equal((await request("SYN-LIMIT-001", auditRoute, asOfficer)).status, 403);
    const supplierRoutes = [["GET", "/supplier/cases/{case}"], ["GET", "/supplier/limits/{case}"]];
    for (const route of supplierRoutes) {
      const response = await request("SYN-LIMIT-001", route, asSupplier);
      assert.equal(response.status, 200, route[1]);
      assert.doesNotMatch(await response.text(), /maximum_negotiation_adjustment|10000/);
      assert.equal((await request("SYN-LIMIT-002", route, asSupplier)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
    }
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const route of officerRoutes) assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
    assert.equal((await request("SYN-LIMIT-001", auditRoute, asAuditor)).status, 403);
    for (const route of supplierRoutes) assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
  } finally {
    await server.stop();
  }
});

test("clarification routes preserve case and supplier scope through Entra grants and revocation", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session };
    assert.equal((await server.post("/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, asOfficer)).status, 201);
    const supplierRoutes = [
      ["GET", "/supplier/cases/{case}/questions"],
      ["GET", "/supplier/cases/{case}/clarifications"],
      ["POST", "/supplier/cases/{case}/questions"],
    ];
    const officerRoutes = [
      ["GET", "/cases/{case}/clarifications"],
      ["GET", "/cases/{case}/clarification-agent"],
      ["POST", "/cases/{case}/clarification-agent"],
      ["POST", "/cases/{case}/clarification-clearances"],
      ["POST", "/cases/{case}/clarifications"],
    ];
    const auditRoute = ["GET", "/audit/clarifications/{case}"];
    const request = (reference, [method, pattern], headers, body = {}) => {
      const path = pattern.replaceAll("{case}", reference);
      return method === "GET" ? server.get(path, headers) : server.post(path, body, headers);
    };
    for (const route of supplierRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asSupplier)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
    }
    for (const route of officerRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asOfficer)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
    }
    assert.equal((await request("SYN-LIMIT-002", auditRoute, asAuditor)).status, 403);
    assert.equal((await request("SYN-LIMIT-001", auditRoute, asOfficer)).status, 403);
    const questionResponse = await request("SYN-LIMIT-001", supplierRoutes[2], asSupplier, { text: "Private delivery question" });
    assert.equal(questionResponse.status, 201);
    const { question_id } = await questionResponse.json();
    assert.equal((await request("SYN-LIMIT-001", supplierRoutes[0], asSupplier)).status, 200);
    assert.equal((await request("SYN-LIMIT-001", officerRoutes[0], asOfficer)).status, 200);
    assert.equal((await request("SYN-LIMIT-001", officerRoutes[1], asOfficer)).status, 200);
    assert.equal((await request("SYN-LIMIT-001", officerRoutes[2], asOfficer)).status, 400);
    const review = { question_id, clarification: "Delivery in ten days", case_limits_version: "case-limits-v1" };
    assert.equal((await request("SYN-LIMIT-001", officerRoutes[3], asOfficer, { ...review, confirm_review: "yes" })).status, 201);
    assert.equal((await request("SYN-LIMIT-001", officerRoutes[4], asOfficer, review)).status, 201);
    const disclosed = await request("SYN-LIMIT-001", supplierRoutes[1], asSupplier);
    assert.equal(disclosed.status, 200);
    assert.match(await disclosed.text(), /Delivery in ten days/);
    const audit = await request("SYN-LIMIT-001", auditRoute, asAuditor);
    assert.equal(audit.status, 200);
    assert.match((await audit.json()).clearances[0].approved_by, /^person-/);
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const route of supplierRoutes) assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
    for (const route of officerRoutes) assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
    assert.equal((await request("SYN-LIMIT-001", auditRoute, asAuditor)).status, 403);
  } finally {
    await server.stop();
  }
});

test("escalation decisions and reviewer queues remain within assigned cases", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"], [oid.auditor, "Procurement.Auditor"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-ESC-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-ESC-002", action: "grant",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "SYN-LIMIT-001", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const asOfficer = { cookie: officer.session };
    const asReviewer = { cookie: reviewer.session };
    const asAuditor = { cookie: auditor.session };
    assert.equal((await server.get("/officer/cases/SYN-LIMIT-001/limits-review", asReviewer)).status, 200);
    assert.equal((await server.get("/officer/cases/SYN-LIMIT-002/limits-review", asReviewer)).status, 403);
    assert.equal((await server.post("/cases/SYN-ESC-001/escalations", {
      reason: "Synthetic eligibility uncertainty", kind: "mandatory-eligibility",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/SYN-ESC-002/escalations", {
      reason: "Other case secret", kind: "manual",
    }, asOfficer)).status, 303);
    const queue = await server.get("/escalations", asReviewer);
    assert.equal(queue.status, 200);
    const queueText = await queue.text();
    assert.match(queueText, /SYN-ESC-001-ESCALATION/);
    assert.match(queueText, /href="\/cases\/SYN-ESC-001"/);
    assert.doesNotMatch(queueText, /SYN-ESC-002|Other case secret/);
    assert.equal((await server.get("/cases/SYN-ESC-001", asReviewer)).status, 200);
    assert.equal((await server.post("/cases/SYN-ESC-001/edit", { quantity: "3" }, asReviewer)).status, 403);
    assert.equal((await server.post("/cases/SYN-ESC-001/steps/eligibility-review/complete", {}, asOfficer)).status, 409);
    assert.equal((await server.post("/cases/SYN-ESC-001/steps/administrative-check/complete", {}, asOfficer)).status, 303);
    assert.equal((await server.post("/escalations/SYN-ESC-002-ESCALATION/review", {}, asReviewer)).status, 403);
    const action = "/escalations/SYN-ESC-001-ESCALATION";
    assert.equal((await server.post(`${action}/review`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/awaiting-information`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/review`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "proceed", rationale: "Cannot waive this guardrail",
    }, asReviewer)).status, 409);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "transfer", rationale: "Need a senior reviewer", target_role: "senior-procurement-reviewer",
    }, asReviewer)).status, 403);
    assert.equal((await server.post(`${action}/decision`, {
      outcome: "return", rationale: "Provide the missing evidence", named_recipient: "case officer",
      specified_action: "Request the evidence",
    }, asReviewer)).status, 303);
    const evidence = await server.get("/audit/cases/SYN-ESC-001", asAuditor);
    assert.equal(evidence.status, 200);
    const decision = (await evidence.json()).escalations[0].decision_record;
    assert.equal(decision.actor_role, "procurement-reviewer");
    assert.equal(decision.authority_current_and_sufficient, true);
    assert.equal(decision.typed_outcome, "return");
    assert.equal((await server.post("/cases/SYN-ESC-001/escalations", {
      reason: "Synthetic follow-up", kind: "manual",
    }, asOfficer)).status, 303);
    const followUp = "/escalations/SYN-ESC-001-ESC-2";
    assert.equal((await server.post(`${followUp}/review`, {}, asReviewer)).status, 303);
    assert.equal((await server.post(`${followUp}/decision`, {
      outcome: "proceed", rationale: "The synthetic issue is resolved",
    }, asReviewer)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "SYN-LIMIT-001", action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.get("/officer/cases/SYN-LIMIT-001/limits-review", asReviewer)).status, 403);
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-ESC-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get("/cases/SYN-ESC-001", asReviewer)).status, 403);
    assert.doesNotMatch(await (await server.get("/escalations", asReviewer)).text(), /SYN-ESC-001/);
    assert.equal((await server.post(`${action}/review`, {}, asReviewer)).status, 403);
    assert.equal((await server.post("/cases/SYN-ESC-001/escalations", {
      reason: "After revoke", kind: "manual",
    }, asOfficer)).status, 403);
    assert.equal((await server.get("/audit/cases/SYN-ESC-001", asAuditor)).status, 403);
  } finally {
    await server.stop();
  }
});

test("assigned Entra officers can approve and apply evaluation advice", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-REVIEW-001", action: "grant",
    }, asAdmin)).status, 303);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.stranger, role: "Procurement.Staff", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "SYN-REVIEW-001", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session };
    const asStaff = { cookie: staff.session };
    const review = "/officer/cases/SYN-REVIEW-001/reviews";
    const award = "/officer/cases/SYN-REVIEW-001/award";
    for (const suffix of ["reviews/agent", "award/agent"]) {
      assert.equal((await server.post(`/officer/cases/SYNTH-TENDER-R1/${suffix}`, {}, asOfficer)).status, 403);
      assert.equal((await server.post(`/officer/cases/SYN-REVIEW-001/${suffix}`, {}, asStaff)).status, 403);
    }
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    const proposal = await server.post(`${review}/agent`, {
      supplier_organisation: "org-amber-pine", offer_version: "offer-A-v2",
    }, asOfficer);
    assert.equal(proposal.status, 201);
    const reviewRun = await proposal.json();
    assert.equal((await server.get(`${review}/agent/${reviewRun.runId}`, asOfficer)).status, 200);
    assert.equal((await server.post(`${review}/agent/${reviewRun.runId}/qualification`, {
      case_id: "REVIEW-001", path: "scripted", contract_hash: "a".repeat(64),
    }, asOfficer)).status, 200);
    assert.equal((await server.post(`${review}/agent/${reviewRun.runId}/decision`, {
      decision: "approved", output_hash: reviewRun.record.outputHash,
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`${review}/agent/${reviewRun.runId}/apply`, {}, asOfficer)).status, 201);
    const second = await server.post(`${review}/start`, {
      supplier_organisation: "org-silver-birch", offer_version: "offer-B-v1",
    }, asOfficer);
    assert.equal(second.status, 201);
    const { review_id: secondReview } = await second.json();
    assert.equal((await server.post(`${review}/${secondReview}/complete`, { status: "completed" }, asOfficer)).status, 201);
    for (const [organisation, version, evidence, score, reviewId] of [
      ["org-amber-pine", "offer-A-v2", "evidence-A-v2", "4", reviewRun.review_id],
      ["org-silver-birch", "offer-B-v1", "evidence-B-v1", "3", secondReview],
    ]) {
      assert.equal((await server.post(`${award}/assessment`, {
        supplier_organisation: organisation, offer_version: version, review_id: reviewId,
        eligibility: "eligible", evidence_refs: evidence, score, rationale: "Synthetic evidence reviewed",
      }, asOfficer)).status, 201);
    }
    const comparison = await server.post(`${award}/comparison`, {}, asOfficer);
    assert.equal(comparison.status, 201);
    const { comparison_id } = await comparison.json();
    const advice = await server.post(`${award}/agent`, { comparison_id }, asOfficer);
    assert.equal(advice.status, 201);
    const awardRun = await advice.json();
    assert.equal((await server.get(`${award}/agent/${awardRun.runId}`, asOfficer)).status, 200);
    assert.equal((await server.post(`${award}/agent/${awardRun.runId}/qualification`, {
      case_id: "AWARD-001", path: "scripted", contract_hash: "a".repeat(64),
    }, asOfficer)).status, 200);
    assert.equal((await server.post(`${award}/agent/${awardRun.runId}/decision`, {
      decision: "approved", output_hash: awardRun.record.outputHash,
    }, asOfficer)).status, 201);
    assert.equal((await server.post(`${award}/agent/${awardRun.runId}/apply`, {}, asOfficer)).status, 201);
    assert.equal(server.inference.calls.length, 2);
    for (const [kind, runId] of [["reviews", reviewRun.runId], ["award", awardRun.runId]]) {
      const path = `/officer/cases/SYN-REVIEW-001/${kind}/agent/${runId}`;
      const cross = `/officer/cases/SYNTH-TENDER-R1/${kind}/agent/${runId}`;
      assert.equal((await server.get(path, asStaff)).status, 403);
      assert.equal((await server.get(cross, asOfficer)).status, 403);
      for (const action of ["decision", "apply", "qualification"]) {
        assert.equal((await server.post(`${path}/${action}`, {}, asStaff)).status, 403);
        assert.equal((await server.post(`${cross}/${action}`, {}, asOfficer)).status, 403);
      }
    }
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-REVIEW-001", action: "revoke",
    }, asAdmin)).status, 303);
    for (const route of [`${review}/agent/${reviewRun.runId}`, `${award}/agent/${awardRun.runId}`]) {
      assert.equal((await server.get(route, asOfficer)).status, 403);
      assert.equal((await server.post(`${route}/decision`, { decision: "approved", output_hash: "stale" }, asOfficer)).status, 403);
      assert.equal((await server.post(`${route}/apply`, {}, asOfficer)).status, 403);
      assert.equal((await server.post(`${route}/qualification`, {}, asOfficer)).status, 403);
    }
    assert.equal((await server.post(`${review}/agent`, {}, asOfficer)).status, 403);
    assert.equal((await server.post(`${award}/agent`, {}, asOfficer)).status, 403);
  } finally {
    await server.stop();
  }
});

test("review and award actions use assigned Entra officers and preserve their decision evidence", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [
      [oid.officer, "Procurement.Officer"], [oid.auditor, "Procurement.Auditor"], [oid.stranger, "Procurement.Staff"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-REVIEW-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session };
    const asAuditor = { cookie: auditor.session };
    const asStaff = { cookie: staff.session };
    const review = "/officer/cases/SYN-REVIEW-001/reviews";
    const award = "/officer/cases/SYN-REVIEW-001/award";
    const managedRoutes = [
      ["GET", "reviews/window"], ["POST", "reviews/open"], ["POST", "reviews/start"], ["POST", "reviews/manual"],
      ["GET", "award"], ["GET", "award/portal"], ["POST", "award/assessment"], ["POST", "award/comparison"],
      ["POST", "award/inspect"], ["POST", "award/decision"], ["POST", "award/sign"],
    ];
    const routeRequest = (reference, [method, suffix], headers) => method === "GET"
      ? server.get(`/officer/cases/${reference}/${suffix}`, headers)
      : server.post(`/officer/cases/${reference}/${suffix}`, {}, headers);
    for (const route of managedRoutes) {
      assert.equal((await routeRequest("SYNTH-TENDER-R1", route, asOfficer)).status, 403, route[1]);
      assert.equal((await routeRequest("SYN-REVIEW-001", route, asStaff)).status, 403, route[1]);
    }
    assert.equal((await server.get(`${review}/window`, asOfficer)).status, 200);
    assert.equal((await server.post(`${review}/open`, {}, asStaff)).status, 403);
    assert.equal((await server.post(`${review}/open`, {}, asOfficer)).status, 201);
    assert.equal((await server.get(review, asStaff)).status, 200);
    assert.equal((await server.get(award, asOfficer)).status, 200);
    assert.equal((await server.get(`${award}/portal`, asOfficer)).status, 200);
    assert.equal((await server.get("/audit/reviews/SYN-REVIEW-001", asAuditor)).status, 200);
    assert.equal((await server.get("/audit/reviews/SYNTH-TENDER-R1", asAuditor)).status, 403);
    const reviewed = [];
    for (const [organisation, version] of [["org-amber-pine", "offer-A-v2"], ["org-silver-birch", "offer-B-v1"]]) {
      const start = await server.post(`${review}/start`, { supplier_organisation: organisation, offer_version: version }, asOfficer);
      assert.equal(start.status, 201);
      const { review_id } = await start.json();
      const status = organisation === "org-silver-birch" ? "failed" : "completed";
      assert.equal((await server.post(`${review}/${review_id}/complete`, { status }, asOfficer)).status, 201);
      if (status === "failed") {
        const manual = await server.post(`${review}/manual`, {
          supplier_organisation: organisation, offer_version: version, evidence_refs: "evidence-B-v1", rationale_ref: "synthetic-review",
        }, asOfficer);
        assert.equal(manual.status, 201);
        reviewed.push((await manual.json()).review_id);
      } else reviewed.push(review_id);
    }
    for (const [index, [organisation, version, evidence, score]] of [
      ["org-amber-pine", "offer-A-v2", "evidence-A-v2", "4"],
      ["org-silver-birch", "offer-B-v1", "evidence-B-v1", "3"],
    ].entries()) {
      const response = await server.post(`${award}/assessment`, {
        supplier_organisation: organisation, offer_version: version, review_id: reviewed[index],
        eligibility: "eligible", evidence_refs: evidence, score, rationale: "Synthetic evidence reviewed",
      }, asOfficer);
      assert.equal(response.status, 201);
    }
    const comparison = await server.post(`${award}/comparison`, {}, asOfficer);
    assert.equal(comparison.status, 201);
    const { comparison_id } = await comparison.json();
    assert.equal((await server.post(`${award}/inspect`, { comparison_id }, asOfficer)).status, 201);
    const decision = await server.post(`${award}/decision`, {
      comparison_id, supplier_organisation: "org-amber-pine", reason: "Higher score",
    }, asOfficer);
    assert.equal(decision.status, 201);
    const { award_id } = await decision.json();
    assert.equal((await server.post(`${award}/sign`, { award_id }, asOfficer)).status, 201);
    assert.equal((await server.get("/audit/awards/SYNTH-TENDER-R1", asAuditor)).status, 403);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-REVIEW-001", action: "revoke",
    }, asAdmin)).status, 303);
    assert.equal((await server.get(review, asOfficer)).status, 403);
    for (const route of [...managedRoutes, ["POST", `reviews/${reviewed[0]}/complete`]]) {
      assert.equal((await routeRequest("SYN-REVIEW-001", route, asOfficer)).status, 403, route[1]);
    }
    const audit = await server.get("/audit/awards/SYN-REVIEW-001", asAuditor);
    assert.equal(audit.status, 200);
    const recorded = (await audit.json()).awards.find((item) => item.award_id === award_id);
    assert.match(recorded.decided_by, /^person-[0-9a-f-]{36}$/);
    assert.equal(recorded.decider_role, "authorised-procurement-officer");
    for (const subject of [oid.auditor, oid.stranger]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-REVIEW-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get("/audit/reviews/SYN-REVIEW-001", asAuditor)).status, 403);
    assert.equal((await server.get("/audit/awards/SYN-REVIEW-001", asAuditor)).status, 403);
    assert.equal((await server.get(review, asStaff)).status, 403);
  } finally {
    await server.stop();
  }
});

test("offer observation routes enforce case roles and supplier scope", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session };
    const officerRoutes = [
      "/officer/cases/{case}/offer-readiness",
      "/officer/cases/{case}/deadline-snapshot",
      "/officer/cases/{case}/offer-register",
    ];
    const auditRoutes = [
      "/audit/offers/{case}", "/audit/offer-history/{case}", "/audit/access/cases/{case}",
      "/gateway/audit/cases/{case}", "/audit/a2a/{case}", "/officer/cases/{case}/deadline-snapshot",
    ];
    const supplierRoutes = ["/supplier/cases/{case}/offer-history"];
    const request = (reference, pattern, headers) => server.get(pattern.replaceAll("{case}", reference), headers);
    for (const [routes, headers] of [[officerRoutes, asOfficer], [auditRoutes, asAuditor], [supplierRoutes, asSupplier]]) {
      for (const route of routes) {
        assert.equal((await request("SYN-LIMIT-001", route, headers)).status, 200, route);
        assert.equal((await request("SYN-LIMIT-002", route, headers)).status, 403, route);
      }
    }
    for (const route of officerRoutes) assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route);
    for (const route of auditRoutes.filter((item) => !item.includes("deadline-snapshot"))) {
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route);
    }
    for (const route of supplierRoutes) assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route);
    const history = await (await request("SYN-LIMIT-001", supplierRoutes[0], asSupplier)).text();
    assert.match(history, /org-amber-pine/);
    assert.doesNotMatch(history, /org-silver-birch|SYNTHETIC-CONFIDENTIAL-OFFER-B/);
    const list = await (await server.get("/supplier/tenders/offers", asSupplier)).text();
    assert.match(list, /SYN-LIMIT-001/);
    assert.doesNotMatch(list, /SYN-LIMIT-002/);
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const [routes, headers] of [[officerRoutes, asOfficer], [auditRoutes, asAuditor], [supplierRoutes, asSupplier]]) {
      for (const route of routes) assert.equal((await request("SYN-LIMIT-001", route, headers)).status, 403, route);
    }
    const revokedList = await (await server.get("/supplier/tenders/offers", asSupplier)).text();
    assert.doesNotMatch(revokedList, /SYN-LIMIT-001|SYN-LIMIT-002/);
  } finally {
    await server.stop();
  }
});

test("negotiation routes enforce current case roles for officers, auditors and suppliers", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session };
    const term = "delivery-adjustment-units";
    const officerRoutes = [
      ["GET", "/cases/{case}/negotiation", undefined, 200],
      ["GET", "/negotiation/{case}", undefined, 200],
      ["GET", "/cases/{case}/negotiation-agent", undefined, 200],
      ["POST", "/cases/{case}/negotiation-agent", {}, 400],
      ["POST", "/negotiation/{case}/procedure", {
        procedure_type: "simple-procedure", documents_published: "yes", documents_reference: "SYN-DOCUMENTS",
        negotiation_conditions: "Negotiation covers the delivery adjustment for eligible suppliers.",
        rule_context: JSON.stringify(deliveryRuleContext),
      }, 201],
      ["POST", "/negotiation/{case}/context", {}, 400],
      ["POST", "/negotiation/{case}/envelope", {
        policy_version: negotiationRules.version, case_version: "CASE-001", term,
        baseline: "100", minimum: "100", maximum: "110",
      }, 201],
      ["POST", "/negotiation/{case}/positions", { term, value: "105", case_version: "CASE-001" }, 201],
      ["POST", "/negotiation/{case}/close", {}, 200],
    ];
    const supplierRoutes = [
      ["GET", "/supplier/cases/{case}/negotiation"],
      ["GET", "/supplier/cases/{case}/correspondence"],
    ];
    const auditRoutes = [
      ["GET", "/audit/negotiation/{case}"],
      ["GET", "/audit/correspondence/{case}/org-amber-pine"],
    ];
    const request = (reference, [method, pattern, body], headers) => {
      const path = pattern.replaceAll("{case}", reference);
      return method === "GET" ? server.get(path, headers) : server.post(path, body, headers);
    };
    for (const route of officerRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asOfficer)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, route[3], route[1]);
    }
    for (const route of supplierRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asSupplier)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
      const response = await request("SYN-LIMIT-001", route, asSupplier);
      assert.equal(response.status, 200, route[1]);
      const body = await response.text();
      assert.match(body, /105 units/);
      assert.doesNotMatch(body, /maximum|org-silver-birch/);
    }
    for (const route of auditRoutes) {
      assert.equal((await request("SYN-LIMIT-002", route, asAuditor)).status, 403, route[1]);
      assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
      const response = await request("SYN-LIMIT-001", route, asAuditor);
      assert.equal(response.status, 200, route[1]);
      if (route[1].startsWith("/audit/negotiation")) assert.match((await response.json()).positions[0].actor, /^person-/);
    }
    for (const subject of [oid.officer, oid.auditor, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const route of officerRoutes) assert.equal((await request("SYN-LIMIT-001", route, asOfficer)).status, 403, route[1]);
    for (const route of supplierRoutes) assert.equal((await request("SYN-LIMIT-001", route, asSupplier)).status, 403, route[1]);
    for (const route of auditRoutes) assert.equal((await request("SYN-LIMIT-001", route, asAuditor)).status, 403, route[1]);
  } finally {
    await server.stop();
  }
});

test("assigned officers can use case audit-agent routes until their case grant is revoked", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Staff"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const staff = await signIn(server, oid.stranger, ["Procurement.Staff"]);
    const asOfficer = { cookie: officer.session };
    const asStaff = { cookie: staff.session };
    for (const reference of ["AGENT-A-SYNTHETIC", "AGENT-B-SYNTHETIC"]) {
      assert.equal((await server.post("/cases", { reference, need: reference, quantity: "1" }, asOfficer)).status, 303);
    }
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "AGENT-A-SYNTHETIC", action: "grant" }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.stranger}/case-assignments`, {
      case: "AGENT-A-SYNTHETIC", action: "grant",
    }, asAdmin)).status, 303);
    assert.equal((await server.post("/cases/AGENT-A-SYNTHETIC/escalations", {
      reason: "Synthetic evidence for audit", kind: "manual",
    }, asOfficer)).status, 303);
    const base = "/cases/AGENT-A-SYNTHETIC/audit-agent";
    assert.equal((await server.get(base, asStaff)).status, 200);
    assert.equal((await server.post(base, {}, asStaff)).status, 403);
    const proposed = await server.post(base, {}, asOfficer);
    const run = await proposed.json();
    assert.equal(proposed.status, 201, JSON.stringify(run));
    assert.equal((await server.post(`${base}/${run.runId}/decision`, {
      decision: "approved", output_hash: run.record.outputHash,
    }, asOfficer)).status, 200);
    assert.equal((await server.post(`${base}/${run.runId}/publish`, {}, asOfficer)).status, 201);
    const routes = [
      ["GET", "", 200],
      ["POST", "", 201],
      ["POST", `/${run.runId}/decision`, 409],
      ["POST", `/${run.runId}/publish`, 409],
    ];
    const request = (reference, [method, suffix], headers = asOfficer) => method === "GET"
      ? server.get(`/cases/${reference}/audit-agent${suffix}`, headers)
      : server.post(`/cases/${reference}/audit-agent${suffix}`, {}, headers);
    for (const route of routes) {
      assert.equal((await request("AGENT-B-SYNTHETIC", route)).status, 403, route[1]);
      if (route[0] === "POST") assert.equal((await request("AGENT-A-SYNTHETIC", route, asStaff)).status, 403, route[1]);
    }
    assert.equal((await server.post(assignment, { case: "AGENT-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    for (const route of routes) assert.equal((await request("AGENT-A-SYNTHETIC", route)).status, 403, route[1]);
  } finally {
    await server.stop();
  }
});

test("evidence delivery preserves case scope and separates assembly, release and audit", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.stranger, "Procurement.Reviewer", "org-north"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-REVIEW-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officerAssignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(officerAssignment, { case: "SYNTH-TENDER-R1", action: "grant" }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asReviewer = { cookie: reviewer.session };
    const asAuditor = { cookie: auditor.session };
    const asSupplier = { cookie: supplier.session };
    const otherReview = "/officer/cases/SYNTH-TENDER-R1/reviews";
    assert.equal((await server.post(`${otherReview}/open`, {}, asOfficer)).status, 201);
    const started = await server.post(`${otherReview}/start`, {
      supplier_organisation: "org-amber-pine", offer_version: "SYNTH-OFFER-A-v2",
    }, asOfficer);
    assert.equal(started.status, 201);
    const otherReviewId = (await started.json()).review_id;
    assert.equal((await server.post(`${otherReview}/${otherReviewId}/complete`, { status: "completed" }, asOfficer)).status, 201);
    assert.equal((await server.post("/officer/cases/SYNTH-TENDER-R1/award/assessment", {
      supplier_organisation: "org-amber-pine", offer_version: "SYNTH-OFFER-A-v2", review_id: otherReviewId,
      eligibility: "eligible", evidence_refs: "SYNTH-EVIDENCE-A-v2-01", score: "4", rationale: "OTHER-CASE-PRIVATE-MARKER",
    }, asOfficer)).status, 201);
    const register = (reference) => ({
      case: reference, applicant: "org-amber-pine", kind: "written-response", received_on: "2026-01-02",
      review_reference: `REVIEW-${reference}`, contested_decision: "Synthetic decision",
    });
    const other = await server.post("/evidence-delivery/requests", register("SYNTH-TENDER-R1"), asOfficer);
    assert.equal(other.status, 201);
    const otherId = (await other.json()).request_id;
    assert.equal((await server.post(officerAssignment, { case: "SYNTH-TENDER-R1", action: "revoke" }, asAdmin)).status, 303);

    const created = await server.post("/evidence-delivery/requests", register("SYN-REVIEW-001"), asOfficer);
    assert.equal(created.status, 201);
    const requestId = (await created.json()).request_id;
    const requestPath = `/evidence-delivery/requests/${requestId}`;
    assert.equal((await server.get(requestPath, asOfficer)).status, 200);
    assert.equal((await server.post("/evidence-delivery/requests", register("SYNTH-TENDER-R1"), asOfficer)).status, 403);
    assert.equal((await server.get(`/evidence-delivery/requests/${otherId}`, asOfficer)).status, 403);
    assert.equal((await server.get(`/evidence-delivery/requests/${otherId}/audit`, asAuditor)).status, 403);
    const listing = await server.get("/evidence-delivery/requests", asOfficer);
    assert.deepEqual((await listing.json()).requests.map((item) => item.request_id), [requestId]);
    assert.equal((await server.get(requestPath, asSupplier)).status, 403);
    assert.equal((await server.post(`${requestPath}/packages`, {}, asReviewer)).status, 403);
    const oldPackage = await server.post(`${requestPath}/packages`, {}, asOfficer);
    assert.equal(oldPackage.status, 201);
    const oldId = (await oldPackage.json()).package_id;
    await server.store.run((db) => {
      const pack = db.prepare("SELECT * FROM evidence_delivery_packages WHERE package_id = ?").get(oldId);
      const assessment = db.prepare("SELECT * FROM award_assessments WHERE tender_id = ?").get("SYNTH-TENDER-R1");
      const items = [...JSON.parse(pack.items_json), {
        item_id: `award_assessments:${assessment.assessment_id}`, source: "award_assessments",
        supplier_scope: assessment.supplier_org, confidentiality: "supplier-confidential", record: assessment,
      }].sort((a, b) => a.item_id.localeCompare(b.item_id));
      const hash = (value) => createHash("sha256").update(canonical(value)).digest("hex");
      const manifest = JSON.parse(pack.manifest_json);
      manifest.items = items.map(({ record, ...item }) => ({ ...item, sha256: hash(record) }));
      manifest.renditions["review-body"].sha256 = hash(items);
      manifest.renditions.party.sha256 = hash(items.filter((item) =>
        item.supplier_scope === null || item.supplier_scope === "org-amber-pine"));
      db.prepare(`UPDATE evidence_delivery_packages SET manifest_json = ?, manifest_hash = ?, items_json = ?, status = 'released'
        WHERE package_id = ?`).run(JSON.stringify(manifest), hash(manifest), JSON.stringify(items), oldId);
      db.prepare("UPDATE evidence_delivery_requests SET released_package_id = ? WHERE request_id = ?").run(oldId, requestId);
    });
    const legacy = await server.get(`/evidence-delivery/packages/${oldId}/export?rendition=party`, asOfficer);
    assert.equal(legacy.status, 409, "a previously released cross-case package must not be exported");
    assert.doesNotMatch(await legacy.text(), /OTHER-CASE-PRIVATE-MARKER/);
    const assembled = await server.post(`${requestPath}/packages`, {}, asOfficer);
    assert.equal(assembled.status, 201);
    const packageData = await assembled.json();
    assert.doesNotMatch(JSON.stringify(packageData.manifest), /OTHER-CASE-PRIVATE-MARKER/);
    const packagePath = `/evidence-delivery/packages/${packageData.package_id}`;
    const approval = { decision: "approved", manifest_hash: packageData.manifest_hash, note: "Synthetic release" };
    assert.equal((await server.post(`${packagePath}/decision`, approval, asOfficer)).status, 403);
    assert.equal((await server.post(`${packagePath}/decision`, approval, asReviewer)).status, 200);
    const exported = await server.get(`${packagePath}/export?rendition=party`, asOfficer);
    assert.equal(exported.status, 200);
    assert.doesNotMatch(await exported.text(), /OTHER-CASE-PRIVATE-MARKER|org-silver-birch/);
    assert.equal((await server.get(`${packagePath}/export?rendition=review-body`, asReviewer)).status, 200);
    assert.equal((await server.post(`${requestPath}/delivery`, {
      delivered_on: "2026-01-03", channel_reference: "SYNTHETIC-CHANNEL",
    }, asOfficer)).status, 201);
    assert.equal((await server.get(`${requestPath}/audit`, asOfficer)).status, 403);
    const audit = await server.get(`${requestPath}/audit`, asAuditor);
    assert.equal(audit.status, 200);
    assert.equal((await audit.json()).chain_verified, true);
    for (const subject of [oid.officer, oid.stranger, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-REVIEW-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get(requestPath, asOfficer)).status, 403);
    assert.equal((await server.post(`${requestPath}/packages`, {}, asOfficer)).status, 403);
    assert.equal((await server.post(`${requestPath}/delivery`, {
      delivered_on: "2026-01-03", channel_reference: "SYNTHETIC-CHANNEL",
    }, asOfficer)).status, 403);
    assert.equal((await server.post(`${packagePath}/decision`, approval, asReviewer)).status, 403);
    assert.equal((await server.get(`${packagePath}/export?rendition=review-body`, asReviewer)).status, 403);
    assert.equal((await server.get(`${requestPath}/audit`, asAuditor)).status, 403);
    assert.equal((await server.get(`${packagePath}/export?rendition=party`, asOfficer)).status, 403);
  } finally {
    await server.stop();
  }
});

test("supplier records and transparency traces require current case and organisation access", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.auditor, "Procurement.Auditor", "org-north"],
      [oid.officer, "Procurement.Officer", "org-north"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const asSupplier = { cookie: supplier.session };
    const asAuditor = { cookie: auditor.session };
    const record = (reference, suffix) => `/supplier/cases/${reference}/${suffix}`;
    for (const suffix of ["record", "record/download", "timeline"]) {
      const response = await server.get(record("SYN-LIMIT-001", suffix), asSupplier);
      assert.equal(response.status, 200, suffix);
      const body = await response.text();
      assert.match(body, /SYN-LIMIT-001\/org-amber-pine/);
      assert.doesNotMatch(body, /org-silver-birch/);
      assert.equal((await server.get(record("SYN-LIMIT-002", suffix), asSupplier)).status, 403, suffix);
    }
    assert.equal((await server.get(`${record("SYN-LIMIT-001", "record")}?supplier=org-silver-birch`, asSupplier)).status, 403);
    const trace = "/audit/transparency/SYN-LIMIT-001/trace";
    const audited = await server.get(trace, asAuditor);
    assert.equal(audited.status, 200);
    assert.equal((await audited.json()).case, "SYN-LIMIT-001");
    assert.equal((await server.get("/audit/transparency/SYN-LIMIT-002/trace", asAuditor)).status, 403);
    assert.equal((await server.get(trace, { cookie: officer.session })).status, 403);
    for (const subject of [oid.supplier, oid.auditor]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    for (const suffix of ["record", "record/download", "timeline"]) {
      assert.equal((await server.get(record("SYN-LIMIT-001", suffix), asSupplier)).status, 403, suffix);
    }
    assert.equal((await server.get(trace, asAuditor)).status, 403);
  } finally {
    await server.stop();
  }
});

test("effort reports and opt-in observations respect case and supplier scope", async () => {
  const server = await start({ ...entraEnv(), OBSERVED_EFFORT_ENABLED: "true" });
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-north"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
    ]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const asOfficer = { cookie: officer.session };
    const asSupplier = { cookie: supplier.session };
    const report = (reference, subject) => ({
      case: reference, subject, hours: "1.5", kind: "measured", activity: "synthetic review",
    });
    const observation = (reference, supplierSide = false) => ({
      case: reference, event_id: supplierSide ? "22222222-2222-4222-8222-222222222222" : "11111111-1111-4111-8111-111111111111",
      activity: supplierSide ? "response-preparation" : "case-review", active_seconds: "30",
      ...(supplierSide ? { response_reference: "synthetic-response" } : {}),
    });
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-001", "buyer"), asOfficer)).status, 201);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-001", "org-amber-pine"), asSupplier)).status, 201);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-001", "org-silver-birch"), asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-002", "buyer"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-002", "org-amber-pine"), asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-001"), asOfficer)).status, 201);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-001", true), asSupplier)).status, 201);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-002"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-002", true), asSupplier)).status, 403);
    const read = await server.get("/measurement/effort?case=SYN-LIMIT-001", asOfficer);
    assert.equal(read.status, 200);
    assert.equal((await read.json()).reports.length, 2);
    assert.equal((await server.get("/measurement/effort?case=SYN-LIMIT-002", asOfficer)).status, 403);
    assert.equal((await server.get("/measurement/effort?case=SYN-LIMIT-001", asSupplier)).status, 403);
    for (const subject of [oid.officer, oid.supplier]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get("/measurement/effort?case=SYN-LIMIT-001", asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-001", "buyer"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/effort", report("SYN-LIMIT-001", "org-amber-pine"), asSupplier)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-001"), asOfficer)).status, 403);
    assert.equal((await server.post("/measurement/observed-effort", observation("SYN-LIMIT-001", true), asSupplier)).status, 403);
  } finally {
    await server.stop();
  }
});

test("supplier SME confirmations require current case and organisation authority", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-LIMIT-001", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal((await server.post("/limits/SYN-LIMIT-001/publish", {
      policy_version: "policy-limits-v3", maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000",
    }, { cookie: officer.session })).status, 201);
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.supplier, role: "Supplier.Representative", organisation: "org-amber-pine",
    }, asAdmin)).status, 303);
    const assignment = `/admin/accounts/${oid.supplier}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "grant" }, asAdmin)).status, 303);
    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    const headers = { cookie: supplier.session };
    const path = (reference) => `/supplier/cases/${reference}/sme`;
    const fields = { action_id: "synthetic-response-123", status: "yes", organisation: "org-silver-birch" };
    const confirmed = await server.post(path("SYN-LIMIT-001"), fields, headers);
    assert.equal(confirmed.status, 201);
    assert.equal((await confirmed.json()).organisation, "org-amber-pine");
    assert.equal((await server.post(path("SYN-LIMIT-001"), fields, asAdmin)).status, 403);
    const read = await server.get(`${path("SYN-LIMIT-001")}?action_id=${fields.action_id}`, headers);
    assert.equal(read.status, 200);
    assert.equal((await read.json()).organisation, "org-amber-pine");
    assert.equal((await server.get(`${path("SYN-LIMIT-001")}?action_id=${fields.action_id}`, asAdmin)).status, 403);
    assert.equal((await server.post(path("SYN-LIMIT-002"), fields, headers)).status, 403);
    assert.equal((await server.get(`${path("SYN-LIMIT-002")}?action_id=${fields.action_id}`, headers)).status, 403);
    const usedAction = await server.post(path("SYN-LIMIT-001"), { action_id: "fixture-offer-A-v2", status: "yes" }, headers);
    assert.equal(usedAction.status, confirmed.status, "an ID used in another case is indistinguishable from a fresh ID");
    const reused = await usedAction.json();
    assert.equal(reused.organisation, "org-amber-pine");
    assert.equal(reused.case, "SYN-LIMIT-001");
    assert.equal(reused.status, "yes");
    const offerPath = "/workspace/supplier/SYN-LIMIT-001/offer-A-v1";
    const offerPage = await server.get(offerPath, headers);
    const contentHash = /name="content_hash" value="([^"]+)"/.exec(await offerPage.text())?.[1];
    assert.ok(contentHash);
    assert.equal((await server.post(`${offerPath}/sign`, { version: "offer-A-v1", content_hash: contentHash }, headers)).status, 303);
    const submission = await server.post(`${offerPath}/submit`, new URLSearchParams([
      ["action_id", "fixture-offer-A-v2"], ["version", "offer-A-v1"], ["content_hash", contentHash],
      ["sme_status", "yes"], ["evidence_id", "evidence-A-v1-spec"], ["evidence_id", "evidence-A-v1-price"],
    ]), headers);
    assert.equal(submission.status, 303, "the ID from another case is fresh for submission too");
    const outcome = await server.get(submission.headers.get("location"), headers);
    assert.equal(outcome.status, 200);
    assert.match(await outcome.text(), /Vastu võetud|Accepted/);
    assert.equal((await (await server.get(`${path("SYN-LIMIT-001")}?action_id=fixture-offer-A-v2`, headers)).json()).status, "yes");
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.post(path("SYN-LIMIT-001"), { ...fields, action_id: "synthetic-response-456" }, headers)).status, 403);
    assert.equal((await server.get(`${path("SYN-LIMIT-001")}?action_id=${fields.action_id}`, headers)).status, 403);
  } finally {
    await server.stop();
  }
});

test("measurement context is limited to current assigned buyer roles", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"],
      [oid.auditor, "Procurement.Auditor"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    const path = (reference) => `/measurement/cases/${reference}/context`;
    for (const identity of [officer, reviewer]) {
      const headers = { cookie: identity.session };
      const response = await server.get(path("SYN-LIMIT-001"), headers);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).case, "SYN-LIMIT-001");
      assert.equal((await server.get(path("SYN-LIMIT-002"), headers)).status, 403);
    }
    assert.equal((await server.get(path("SYN-LIMIT-001"), { cookie: auditor.session })).status, 403);
    for (const subject of [oid.officer, oid.stranger]) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "revoke",
      }, asAdmin)).status, 303);
    }
    assert.equal((await server.get(path("SYN-LIMIT-001"), { cookie: officer.session })).status, 403);
    assert.equal((await server.get(path("SYN-LIMIT-001"), { cookie: reviewer.session })).status, 403);
  } finally {
    await server.stop();
  }
});

test("review-application register uses the officer's current case assignments", async () => {
  const server = await startWithInference();
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    for (const [subject, role] of [[oid.officer, "Procurement.Officer"], [oid.stranger, "Procurement.Reviewer"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" }, asAdmin)).status, 303);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, {
        case: "SYN-LIMIT-001", action: "grant",
      }, asAdmin)).status, 303);
    }
    const assignment = `/admin/accounts/${oid.officer}/case-assignments`;
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-002", action: "grant" }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const reviewer = await signIn(server, oid.stranger, ["Procurement.Reviewer"]);
    const asOfficer = { cookie: officer.session };
    const asReviewer = { cookie: reviewer.session };
    const application = (reference) => ({
      case: reference, review_reference: `REVIEW-${reference}`, filed_on: "2026-01-02",
      applicant_role: "supplier", decision: "Synthetic decision", status: "pending", outcome: "pending",
    });
    const otherCase = await server.post("/review-applications", application("SYN-LIMIT-002"), asOfficer);
    assert.equal(otherCase.status, 201);
    const otherId = (await otherCase.json()).id;
    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-002", action: "revoke" }, asAdmin)).status, 303);

    assert.equal((await server.get("/review-applications?case=SYN-LIMIT-001", asOfficer)).status, 200);
    assert.equal((await server.get("/review-applications/page?case=SYN-LIMIT-001", asOfficer)).status, 200);
    assert.equal((await server.post("/review-applications", application("SYN-LIMIT-001"), asOfficer)).status, 201);
    assert.equal((await server.post("/review-applications/coverage", {
      case: "SYN-LIMIT-001", challengeable: "yes", complete: "yes",
    }, asOfficer)).status, 200);
    assert.equal((await server.get("/review-applications?case=SYN-LIMIT-002", asOfficer)).status, 403);
    assert.equal((await server.post("/review-applications", application("SYN-LIMIT-002"), asOfficer)).status, 403);
    assert.equal((await server.post(`/review-applications/${otherId}`, application("SYN-LIMIT-001"), asOfficer)).status, 404);
    assert.equal((await server.get("/review-applications?case=SYN-LIMIT-001", asReviewer)).status, 403);
    assert.equal((await server.post("/review-applications", application("SYN-LIMIT-001"), asReviewer)).status, 403);

    assert.equal((await server.post(assignment, { case: "SYN-LIMIT-001", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/review-applications?case=SYN-LIMIT-001", asOfficer)).status, 403);
    assert.equal((await server.get("/review-applications/page?case=SYN-LIMIT-001", asOfficer)).status, 403);
    assert.equal((await server.post("/review-applications", application("SYN-LIMIT-001"), asOfficer)).status, 403);
    assert.equal((await server.post("/review-applications/coverage", {
      case: "SYN-LIMIT-001", challengeable: "yes", complete: "no",
    }, asOfficer)).status, 403);
  } finally {
    await server.stop();
  }
});

test("every partitioned Entra case route enforces role, case grant, mapping and revocation", async () => {
  const server = await startWithCasePartitions();
  const ownCase = "PARTITION-A-SYNTHETIC";
  const otherCase = "PARTITION-B-SYNTHETIC";
  const O = "Procurement.Officer", S = "Procurement.Staff", R = "Procurement.Reviewer";
  const A = "Procurement.Auditor", P = "Supplier.Representative";
  const people = {
    [O]: ["bbbbbbbb-0000-4000-8000-000000000001", "org-north"],
    [S]: ["bbbbbbbb-0000-4000-8000-000000000002", "org-north"],
    [R]: ["bbbbbbbb-0000-4000-8000-000000000003", "org-north"],
    [A]: ["bbbbbbbb-0000-4000-8000-000000000004", "org-audit"],
    [P]: ["bbbbbbbb-0000-4000-8000-000000000005", "org-amber-pine"],
  };
  const uuid = "00000000-0000-4000-8000-000000000000";
  const routes = [
    ["GET", "/cases/{c}", [O, S, R]], ["GET", "/workspace/officer/{c}", [O, S, R]],
    ["GET", "/audit/cases/{c}", [A]], ["GET", "/measurement/cases/{c}/context", [O, S, R]],
    ["GET", "/cases/{c}/requirements-agent", [O, S, R]], ["GET", "/cases/{c}/audit-agent", [O, S, R, A]],
    ["GET", "/cases/{c}/limits", [O]], ["GET", "/limits/{c}", [O]], ["GET", "/officer/cases/{c}/limits-review", [R]],
    ["GET", "/supplier/cases/{c}", [P]], ["GET", "/supplier/limits/{c}", [P]],
    ["GET", "/cases/{c}/negotiation", [O]], ["GET", "/cases/{c}/negotiation-agent", [O]], ["GET", "/negotiation/{c}", [O]],
    ["GET", "/audit/negotiation/{c}", [A]], ["GET", "/audit/correspondence/{c}/synthetic-thread", [A]],
    ["GET", "/officer/cases/{c}/reviews", [O, S, R]], ["GET", "/officer/cases/{c}/reviews/window", [O]],
    ["GET", `/officer/cases/{c}/reviews/agent/${uuid}`, [O]],
    ["GET", "/officer/cases/{c}/award", [O]], ["GET", "/officer/cases/{c}/award/portal", [O]],
    ["GET", `/officer/cases/{c}/award/agent/${uuid}`, [O]],
    ["GET", "/audit/reviews/{c}", [A]], ["GET", "/audit/awards/{c}", [A]], ["GET", "/audit/transparency/{c}/trace", [A]],
    ["GET", "/audit/offers/{c}", [A]], ["GET", "/audit/offer-history/{c}", [A]], ["GET", "/audit/a2a/{c}", [A]],
    ["GET", "/gateway/audit/cases/{c}", [A]], ["GET", "/audit/clarifications/{c}", [A]],
    ["GET", "/officer/cases/{c}/offer-readiness", [O]], ["GET", "/officer/cases/{c}/offer-register", [O]],
    ["GET", "/officer/cases/{c}/deadline-snapshot", [O, A]],
    ["GET", "/cases/{c}/clarifications", [O]], ["GET", "/cases/{c}/clarification-agent", [O]],
    ["GET", "/workspace/supplier/{c}/draft-1", [P]],
    ...["offers", "sme", "offer-history", "record", "record/download", "timeline", "negotiation", "correspondence",
      "questions", "clarifications"].map((tail) => ["GET", `/supplier/cases/{c}/${tail}`, [P]]),
    ["GET", "/review-applications?case={c}", [O]], ["GET", "/review-applications/page?case={c}", [O]],
    ["GET", "/measurement/effort?case={c}", [O]], ["GET", "/evidence-delivery/requests?case={c}", [O, R, A]],
    ...["edit", "approve", "notice/edit", "notice/validate", "notice/publish", "audit-agent",
      "requirements-agent/propose", "requirements-agent/approve", "requirements-agent/reject", "requirements-agent/apply",
      "clarification-agent", "negotiation-agent", "escalations", "steps/requirements/complete",
      "clarifications", "clarification-clearances"].map((tail) => ["POST", `/cases/{c}/${tail}`, [O]]),
    ["POST", "/cases/{c}/audit-agent/synthetic-run/decision", [O]],
    ...["open", "start", "manual", `agent/${uuid}/decision`, "synthetic-review/complete"]
      .map((tail) => ["POST", `/officer/cases/{c}/reviews/${tail}`, [O]]),
    ...["assessment", "comparison", "inspect", "decision", "sign", "close", `agent/${uuid}/apply`]
      .map((tail) => ["POST", `/officer/cases/{c}/award/${tail}`, [O]]),
    ...["procedure", "context", "envelope", "positions", "close"].map((tail) => ["POST", `/negotiation/{c}/${tail}`, [O]]),
    ...["publish", "amendments", "actions"].map((tail) => ["POST", `/limits/{c}/${tail}`, [O]]),
    ...["questions", "offers", "sme"].map((tail) => ["POST", `/supplier/cases/{c}/${tail}`, [P]]),
    ["POST", "/workspace/supplier/{c}/draft-1/sign", [P]], ["POST", "/workspace/supplier/{c}/draft-1/submit", [P]],
    ...["review", "awaiting-information", "decision"].map((tail) => ["POST", `/escalations/{c}-ESC-1/${tail}`, [R]]),
    ["POST", "/review-applications", [O], true], ["POST", "/measurement/effort", [O], true],
    ["POST", "/evidence-delivery/requests", [O], true],
  ];
  const request = (method, template, reference, headers, formCase) => {
    const path = template.replaceAll("{c}", reference);
    return method === "GET" ? server.get(path, headers)
      : server.post(path, formCase ? { case: reference, subject: "buyer", hours: "1", kind: "measured", activity: "Synthetic" }
        : { version: "0" }, headers);
  };
  const notRouted = async (response) => response.status === 409 &&
    /case-partition-not-routed/.test(await response.clone().text());
  try {
    await server.store.run((db) => {
      for (const id of [ownCase, otherCase]) db.prepare("INSERT INTO offer_supplier_memberships VALUES (?, 'org-amber-pine')").run(id);
      db.prepare("INSERT INTO case_agent_assignments VALUES (?, 'assisted', 'manual', 'Synthetic', 'officer', ?)")
        .run(ownCase, new Date().toISOString());
    });
    for (const id of [ownCase, otherCase]) {
      await server.casePartitions.store(server.store, id).run((db) => {
        db.prepare("INSERT INTO case_limit_configuration VALUES (?, 'policy-limits-v3')").run(id);
        db.prepare(`INSERT INTO case_limit_versions VALUES (?, 1, 'limits-v1', 'published', 'policy-limits-v3',
          'synthetic', '2020-01-01T00:00:00.000Z', ?, ?, NULL, 'synthetic-officer', '2020-01-01T00:00:00.000Z')`)
          .run(id, JSON.stringify({ maximum_total_value_eur: 1000, maximum_negotiation_adjustment_eur: 10 }),
            JSON.stringify({ maximum_total_value_eur: "supplier", maximum_negotiation_adjustment_eur: "internal" }));
        db.prepare("INSERT INTO offer_tenders VALUES (?, '2099-12-31T23:59:59.000Z', 0)").run(id);
        db.prepare("INSERT INTO offer_procedure VALUES (?, 0, 1)").run(id);
        db.prepare("INSERT INTO offer_versions VALUES (?, 'org-amber-pine', 'draft-1', 'Synthetic offer', 100, 'draft', 0)").run(id);
        db.prepare(`INSERT INTO review_tender_configuration
          VALUES (?, 'synthetic-officer', NULL, 0, 'criteria-v1', 'Synthetic criteria', 'rubric-v1', 'Synthetic rubric')`).run(id);
        db.prepare(`INSERT INTO review_procedures
          VALUES (?, '2020-05-01T09:00:00.000Z', 'criteria-v1', 'Synthetic criteria', '2020-04-01T00:00:00.000Z', NULL, NULL)`).run(id);
      });
    }
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    const sessions = {};
    for (const [role, [subject, organisation]] of Object.entries(people)) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin)).status, 303, role);
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: ownCase, action: "grant" }, asAdmin))
        .status, 303, role);
      sessions[role] = { cookie: (await signIn(server, subject, [role])).session };
    }

    const failures = [];
    for (const [method, template, allowed, formCase] of routes) {
      const label = `${method} ${template}`;
      const anonymous = await request(method, template, ownCase, {}, formCase);
      if (![303, 403].includes(anonymous.status)) failures.push(`${label} anonymous ${anonymous.status}`);
      for (const role of Object.keys(people)) {
        const own = await request(method, template, ownCase, sessions[role], formCase);
        if (allowed.includes(role)) {
          if (own.status === 403 || own.status >= 500 || await notRouted(own)) failures.push(`${label} ${role} own ${own.status}`);
          const cross = await request(method, template, otherCase, sessions[role], formCase);
          if (cross.status !== 403) failures.push(`${label} ${role} cross-case ${cross.status}`);
        } else if (own.status !== 403) failures.push(`${label} ${role} wrong-role ${own.status}`);
      }
    }

    const awardGroup = await server.get("/audit/award-cases/SYN-GROUP", sessions[A]);
    assert.equal(awardGroup.status, 403, "multi-case award export stays fail-closed until multi-partition reads exist");
    assert.doesNotMatch(await awardGroup.text(), /SYN-GROUP|PARTITION-A-SYNTHETIC/);

    await server.store.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = ? WHERE case_reference = ?")
      .run(JSON.stringify(["unassigned_case_records"]), ownCase));
    for (const [method, template, allowed, formCase] of routes) {
      const response = await request(method, template, ownCase, sessions[allowed[0]], formCase);
      if (response.status !== 409) failures.push(`${method} ${template} incomplete-mapping ${response.status}`);
    }
    await server.store.run((db) => db.prepare("UPDATE case_partition_map SET unassigned_tables = '[]' WHERE case_reference = ?")
      .run(ownCase));

    for (const [role, [subject]] of Object.entries(people)) {
      assert.equal((await server.post(`/admin/accounts/${subject}/case-assignments`, { case: ownCase, action: "revoke" }, asAdmin))
        .status, 303, role);
    }
    for (const [method, template, allowed, formCase] of routes) {
      for (const role of allowed) {
        const response = await request(method, template, ownCase, sessions[role], formCase);
        if (response.status !== 403) failures.push(`${method} ${template} ${role} revoked ${response.status}`);
      }
    }
    assert.deepEqual(failures, []);
  } finally {
    await server.stop();
  }
});

test("fixture-only and unmigrated case routes fail closed for Entra accounts", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-north",
    }, asAdmin)).status, 303);
    assert.equal((await server.post(`/admin/accounts/${oid.officer}/case-assignments`, {
      case: "SYN-LIMIT-001", action: "grant",
    }, asAdmin)).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    const headers = { cookie: officer.session };
    const routes = [
      ["GET", "/officer/cases/{case}/limits-review"], ["GET", "/escalations"],
      ["POST", "/escalations/{case}-ESC-1/decision"],
      ["GET", "/audit/cases/{case}"], ["GET", "/audit/offers/{case}"],
      ["GET", "/audit/a2a/{case}"],
      ["GET", "/audit/transparency/{case}"], ["GET", "/audit/offer-history/{case}"],
      ["GET", "/supplier/cases/{case}/offers"], ["GET", "/supplier/cases/{case}/timeline"],
      ["GET", "/cases/{case}/future-workflow"], ["GET", "/reporting/outcomes"],
    ];
    for (const reference of ["SYN-LIMIT-001", "SYN-LIMIT-002"]) {
      for (const [method, pattern] of routes) {
        const path = pattern.replaceAll("{case}", reference);
        const response = method === "GET" ? await server.get(path, headers)
          : await server.post(path, { case: reference }, headers);
        assert.equal(response.status, 403, `${method} ${path}`);
      }
    }
  } finally {
    await server.stop();
  }
});

test("Entra register reports aggregate partitioned cases only for readers granted every member case", async () => {
  const server = await startWithCasePartitions();
  const dataset = OUTCOME_REGISTER_DATASET;
  const members = ["PARTITION-A-SYNTHETIC", "PARTITION-B-SYNTHETIC"];
  const asOf = new Date().toISOString();
  const source = await openLocalWorkspace(":memory:", initializeWorkspace);
  let seeded;
  try {
    seeded = await source.run((db) => {
      seedReportingSourceRegisters(db);
      const ids = db.prepare(`SELECT DISTINCT case_id FROM reporting_source_records WHERE dataset_id = ? AND case_id IS NOT NULL
        ORDER BY case_id`).all(dataset).map((row) => row.case_id);
      const assign = db.prepare("UPDATE reporting_source_records SET case_id = ? WHERE dataset_id = ? AND case_id = ?");
      ids.forEach((id, i) => assign.run(members[i % 2], dataset, id));
      return {
        dataset: { ...db.prepare("SELECT * FROM reporting_datasets WHERE id = ?").get(dataset) },
        header: { ...db.prepare("SELECT * FROM reporting_source_registers WHERE dataset_id = ?").get(dataset) },
        records: db.prepare("SELECT * FROM reporting_source_records WHERE dataset_id = ? ORDER BY ordinal").all(dataset).map((row) => ({ ...row })),
        view: JSON.parse(JSON.stringify(sourceRegisterReport(db, dataset, asOf, false))),
        audit: JSON.parse(JSON.stringify(sourceRegisterReport(db, dataset, asOf, true))),
      };
    });
  } finally { await source.close(); }
  const put = (db, table, row, verb = "INSERT") => db.prepare(`${verb} INTO ${table} (${Object.keys(row).join(", ")})
    VALUES (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  const parents = (db) => {
    db.prepare("DELETE FROM reporting_source_records WHERE dataset_id = ?").run(dataset);
    db.prepare("DELETE FROM reporting_dataset_cases WHERE dataset_id = ?").run(dataset);
    put(db, "reporting_datasets", seeded.dataset, "INSERT OR REPLACE");
    put(db, "reporting_source_registers", seeded.header, "INSERT OR REPLACE");
  };
  await server.store.run((db) => {
    parents(db);
    for (const record of seeded.records.filter((row) => row.case_id === null)) put(db, "reporting_source_records", record);
    for (const reference of members) db.prepare("INSERT INTO reporting_dataset_cases VALUES (?, ?)").run(dataset, reference);
  });
  for (const reference of members) {
    await server.casePartitions.store(server.store, reference).run((db) => {
      parents(db);
      for (const record of seeded.records.filter((row) => row.case_id === reference)) put(db, "reporting_source_records", record);
    });
  }
  const view = `/reporting/views/outcomes/${dataset}/kpi-view?as_of=${encodeURIComponent(asOf)}`;
  const exported = `/reporting/views/outcomes/${dataset}/audit-export?as_of=${encodeURIComponent(asOf)}`;
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    for (const [subject, role] of [[oid.auditor, "Procurement.Auditor"], [oid.officer, "Procurement.Officer"]]) {
      assert.equal((await server.post("/admin/accounts", { oid: subject, role, organisation: "org-north" },
        { cookie: admin.session })).status, 303);
    }
    const principal = await server.store.run((db) => db.prepare("SELECT principal FROM auth_accounts WHERE oid = ?").get(oid.auditor).principal);
    const grant = (reference, permission, status = "active") => server.store.run((db) => db.prepare(`INSERT INTO workspace_case_permissions
      VALUES (?, ?, ?, ?) ON CONFLICT (identity, case_reference, permission) DO UPDATE SET status = excluded.status`)
      .run(principal, reference, permission, status));
    await grant("*", "reporting-outcomes");
    await grant(members[0], "reporting-audit");
    const auditor = { cookie: (await signIn(server, oid.auditor, ["Procurement.Auditor"])).session };
    const stranger = { cookie: (await signIn(server, oid.officer, ["Procurement.Officer"])).session };

    assert.equal((await server.get(view)).status, 403, "anonymous readers are refused");
    const read = await server.get(view, auditor);
    assert.equal(read.status, 200);
    const body = await read.json();
    assert.equal(body.scope, "reporting-source-register");
    assert.deepEqual(body.cases, members);
    assert.deepEqual(body.evidence, seeded.view, "the partitioned aggregate equals the unsplit register report");
    assert.equal((await server.get(exported, auditor)).status, 403, "audit export needs the audit grant on every member case");
    await grant("*", "reporting-audit");
    const audit = await server.get(exported, auditor);
    assert.equal(audit.status, 200);
    assert.deepEqual((await audit.json()).evidence, seeded.audit);
    assert.equal((await server.get(`/reporting/views/business-case/${dataset}/kpi-view`, auditor)).status, 404);
    assert.equal((await server.get("/reporting/outcomes", auditor)).status, 403, "non-register reporting stays denied");

    const denied = await server.get(view, stranger);
    assert.equal(denied.status, 403);
    assert.doesNotMatch(await denied.text(), /PARTITION-/);

    // An unsplit member's records left in shared are refused rather than reported, and named only to an entitled reader.
    await server.store.run((db) => {
      db.prepare("INSERT INTO reporting_dataset_cases VALUES (?, ?)").run(dataset, "LEGACY-SHARED-SYNTHETIC");
      put(db, "reporting_source_records", { ...seeded.records.find((row) => row.case_id === members[0]),
        ordinal: 100000, record_id: "LEGACY-RECORD", case_id: "LEGACY-SHARED-SYNTHETIC" });
    });
    const unsplit = await server.get(view, auditor);
    assert.equal(unsplit.status, 409);
    assert.deepEqual(await unsplit.json(), { status: "case-partition-not-routed", reason: "case-content-in-shared",
      case_reference: "LEGACY-SHARED-SYNTHETIC" });
    const strangerUnsplit = await server.get(view, stranger);
    assert.equal(strangerUnsplit.status, 403);
    assert.doesNotMatch(await strangerUnsplit.text(), /LEGACY-SHARED/);

    await grant("*", "reporting-outcomes", "revoked");
    assert.equal((await server.get(view, auditor)).status, 403, "a revoked grant releases nothing");
  } finally {
    await server.stop();
  }
});

test("people sign in with Entra into their role workspace; mock identities are refused", async () => {
  const server = await start(entraEnv());
  try {
    assert.equal((await server.get("/login?identity=officer-case-001")).status, 404);
    for (const headers of [{ authorization: "Bearer officer-case-001" }, { cookie: "mock_session=officer-case-001" }]) {
      const response = await server.get("/cases", headers);
      assert.equal(response.status, 303, JSON.stringify(headers));
      assert.match(response.headers.get("location"), /^\/auth\/login\?returnTo=/);
      assert.equal((await server.post("/cases", { need: "x" }, headers)).status, 403);
    }
    assert.equal((await server.get("/campaign/tender-workspaces", { authorization: "Bearer campaign-operator" })).status, 404);

    const unbound = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal(unbound.response.status, 403);
    assert.equal(unbound.session, undefined);

    const weakAdmin = await signIn(server, oid.platform, ["Platform.Administrator"]);
    assert.equal(weakAdmin.response.status, 403, "privileged roles need a multifactor sign-in");
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["pwd", "mfa"] });
    assert.equal(admin.response.status, 303);
    assert.equal(admin.location, "/admin/accounts");
    assert.ok(admin.session);
    const asAdmin = { cookie: admin.session };
    assert.equal((await server.get("/admin/accounts", asAdmin)).status, 200);
    assert.equal((await server.get("/cases", asAdmin)).status, 403, "platform administrators have no case access");

    for (const [subject, role, organisation] of [
      [oid.officer, "Procurement.Officer", "org-cedar"],
      [oid.supplier, "Supplier.Representative", "org-amber-pine"],
      [oid.institution, "Institution.Administrator", "org-cedar"],
      [oid.auditor, "Procurement.Auditor", "org-cedar"],
    ]) {
      const provisioned = await server.post("/admin/accounts", { oid: subject, role, organisation }, asAdmin);
      assert.equal(provisioned.status, 303, role);
    }
    assert.equal((await server.post("/admin/accounts", { oid: oid.stranger, role: "Supplier.Agent", organisation: "org-cedar" }, asAdmin)).status, 400);
    assert.equal((await server.post("/admin/accounts", { oid: oid.stranger, principal: "officer-case-001" }, asAdmin)).status, 400);
    assert.equal((await server.post("/admin/accounts", { oid: oid.officer, role: "Procurement.Officer", organisation: "org-cedar" }, asAdmin)).status, 409);
    assert.equal((await server.post(`/admin/accounts/${oid.platform}/disable`, {}, asAdmin)).status, 403, "no self-modification");

    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal(officer.location, "/workspace/officer");
    assert.equal((await server.get("/workspace/officer", { cookie: officer.session })).status, 200);
    assert.equal((await server.get("/cases", { cookie: officer.session })).status, 200);
    assert.equal((await server.get("/admin/accounts", { cookie: officer.session })).status, 403);

    const supplier = await signIn(server, oid.supplier, ["Supplier.Representative"]);
    assert.equal(supplier.location, "/workspace/supplier");
    assert.equal((await server.get("/workspace/supplier", { cookie: supplier.session })).status, 200);
    assert.equal((await server.get("/cases", { cookie: supplier.session })).status, 403);

    const institution = await signIn(server, oid.institution, ["Institution.Administrator"], { amr: ["mfa"] });
    assert.equal(institution.location, "/admin/institution");
    const access = await server.get("/admin/institution", { cookie: institution.session });
    assert.equal(access.status, 200);
    assert.match(await access.text(), /org-cedar|Cedar/i);

    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    assert.equal(auditor.location, "/audit/cases");
    assert.equal((await server.get("/audit/cases", { cookie: auditor.session })).status, 200);
    assert.equal((await server.get("/campaign/reporting/contract-views/KPI-001/kpi-view", { cookie: auditor.session })).status, 404);
    assert.equal((await server.get("/audit/clarifications/SYN-LIMIT-001", { cookie: auditor.session })).status, 403);
    assert.equal((await server.get("/audit/clarifications/SYN-LIMIT-002", { cookie: auditor.session })).status, 403);

    const wrongRole = await signIn(server, oid.supplier, ["Procurement.Officer"]);
    assert.equal(wrongRole.response.status, 403, "the provisioned app role must be in the token");

    assert.equal((await server.post(`/admin/accounts/${oid.officer}/disable`, {}, asAdmin)).status, 303);
    const revoked = await server.get("/cases", { cookie: officer.session });
    assert.equal(revoked.status, 303, "disabling an account ends its sessions immediately");
    assert.equal((await signIn(server, oid.officer, ["Procurement.Officer"])).response.status, 403);

    assert.equal((await server.post("/auth/logout", {}, { cookie: supplier.session, origin: "https://evil.example" })).status, 403);
    assert.equal((await server.post("/auth/logout", {}, { cookie: supplier.session })).status, 200);
    assert.equal((await server.get("/workspace/supplier", { cookie: supplier.session })).status, 303);

    const audit = await (await server.get("/admin/accounts", asAdmin)).text();
    assert.match(audit, /account-bootstrapped/);
    assert.match(audit, /account-disable/);
    assert.match(audit, /privileged role signed in without a multifactor amr claim/);
    assert.doesNotMatch(audit, /member@synthetic\.example|eyJ/);
  } finally {
    await server.stop();
  }
});

test("opt-in privacy auditing records Entra access before releasing the response", async () => {
  const server = await start({
    ...entraEnv(), PRIVACY_AUDIT_ENABLED: "true", PRIVACY_AUDIT_HMAC_KEY: "a1".repeat(32),
  });
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.equal((await server.post("/admin/accounts", { oid: oid.officer, role: "Procurement.Officer", organisation: "org-cedar" },
      { cookie: admin.session })).status, 303);
    const officer = await signIn(server, oid.officer, ["Procurement.Officer"]);
    assert.equal((await server.get("/cases?case=PRIVATE-CASE-CANARY&token=PRIVATE-TOKEN-CANARY",
      { cookie: officer.session })).status, 200);
    assert.equal((await server.get("/cases", { cookie: admin.session })).status, 403);
    assert.equal((await server.get("/cases")).status, 303);

    const db = new DatabaseSync(server.caseDb);
    try {
      const rows = db.prepare("SELECT * FROM privacy_access_events ORDER BY id").all();
      assert.ok(rows.some((row) => row.actor_oid === oid.officer && row.action === "GET /cases" && row.status_code === 200));
      assert.ok(rows.some((row) => row.actor_oid === oid.platform && row.action === "GET /cases" && row.status_code === 403));
      assert.ok(rows.some((row) => row.actor_oid === null && row.action === "GET /cases" && row.status_code === 303));
      assert.ok(rows.every((row) => row.purpose === "security-access-audit"));
      assert.doesNotMatch(JSON.stringify(rows), /PRIVATE-|person-[0-9a-f]{8}-|__Host-procurement_session/i);
      db.exec(`CREATE TRIGGER fail_privacy_audit BEFORE INSERT ON privacy_access_events
        BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END`);
    } finally {
      db.close();
    }
    const failed = await server.get("/cases", { cookie: officer.session });
    assert.equal(failed.status, 500);
    assert.doesNotMatch(await failed.text(), /synthetic audit failure|CASE-001/);
  } finally {
    await server.stop();
  }
});

test("forged, misdirected or stale tokens and transactions are refused", async () => {
  const server = await start(entraEnv());
  try {
    const admin = await signIn(server, oid.platform, ["Platform.Administrator"], { amr: ["mfa"] });
    assert.equal((await server.post("/admin/accounts", {
      oid: oid.officer, role: "Procurement.Officer", organisation: "org-cedar",
    }, { cookie: admin.session })).status, 303);
    const now = Math.floor(Date.now() / 1000);
    for (const [name, options, status] of [
      ["rogue signature", { key: rogue.privateKey }, 401],
      ["wrong audience", { shape: (claims) => ({ ...claims, aud: "00000000-0000-4000-8000-000000000000" }) }, 401],
      ["wrong issuer", { shape: (claims) => ({ ...claims, iss: "https://login.microsoftonline.com/other/v2.0" }) }, 401],
      ["other tenant", { shape: (claims) => ({ ...claims, tid: "00000000-0000-4000-8000-000000000000" }) }, 401],
      ["expired", { shape: (claims) => ({ ...claims, exp: now - 3600, iat: now - 7200, nbf: now - 7200 }) }, 401],
      ["replayed nonce", { shape: (claims) => ({ ...claims, nonce: "other" }) }, 401],
      ["forged state", { state: "forged" }, 400],
    ]) {
      const result = await signIn(server, oid.officer, ["Procurement.Officer"], options);
      assert.equal(result.response.status, status, name);
      assert.equal(result.session, undefined, name);
    }
    const missingCookie = await server.get("/auth/callback?code=x&state=y");
    assert.equal(missingCookie.status, 400);

    const redirected = await signIn(server, oid.officer, ["Procurement.Officer"], { returnTo: "//evil.example/steal" });
    assert.equal(redirected.location, "/workspace/officer", "open redirects fall back to the role landing page");
    const deepLink = await signIn(server, oid.officer, ["Procurement.Officer"], { returnTo: "/cases" });
    assert.equal(deepLink.location, "/cases");
  } finally {
    await server.stop();
  }
});

test("sign-in attempts are throttled per client", async () => {
  const server = await start(entraEnv());
  try {
    const statuses = [];
    for (let attempt = 0; attempt < 32; attempt += 1) statuses.push((await server.get("/auth/login")).status);
    assert.equal(statuses[0], 302);
    assert.equal(statuses.at(-1), 429);
  } finally {
    await server.stop();
  }
});

test("the Entra listener refuses requests stamped by another Front Door profile", async () => {
  const frontDoorId = "abcdef01-2345-4678-89ab-cdef01234567";
  const server = await start({ ...entraEnv(), FRONT_DOOR_ORIGIN_MODE: "enabled", FRONT_DOOR_ID: frontDoorId });
  try {
    assert.equal((await server.get("/auth/login", { "x-azure-fdid": "00000000-0000-4000-8000-000000000000" })).status, 403);
    assert.equal((await server.get("/auth/login", { "x-azure-fdid": frontDoorId })).status, 302);
  } finally {
    await server.stop();
  }
});

test("each environment's app registration declares exactly the roles the app enforces, as member-only user roles", async () => {
  const { ENTRA_ROLES } = await import("../../src/identity/config.ts");
  const { appRoles, registrationPlan, roleId } = await import("../../scripts/entra-app-registration.mjs");
  const { provisioningPlan } = await import("../../scripts/entra-provision-user.mjs");
  assert.deepEqual(appRoles().map((role) => role.value).sort(), [...ENTRA_ROLES].sort());
  assert.ok(appRoles().every((role) => role.allowedMemberTypes.join() === "User" && role.id === roleId(role.value)));
  assert.equal(new Set(appRoles().map((role) => role.id)).size, ENTRA_ROLES.length);
  const plan = registrationPlan({ environment: "test", tenantId: tenant, publicBaseUrl: "https://procurement.synthetic.example", runtimePrincipalId: oid.platform });
  assert.equal(plan.signInAudience, "AzureADMyOrg");
  assert.deepEqual(plan.redirectUris, ["https://procurement.synthetic.example/auth/callback"]);
  assert.equal(plan.servicePrincipal.appRoleAssignmentRequired, true);
  assert.deepEqual(plan.federatedCredential.audiences, ["api://AzureADTokenExchange"]);
  assert.equal(plan.federatedCredential.issuer, `https://login.microsoftonline.com/${tenant}/v2.0`);
  assert.throws(() => registrationPlan({ environment: "test", tenantId: tenant, publicBaseUrl: "http://procurement.synthetic.example" }), /https origin/);
  assert.throws(() => registrationPlan({ environment: "production", tenantId: tenant }), /environment/);
  const person = { environment: "test", upn: "officer.a@synthetic.example", displayName: "Synthetic officer A", role: "Procurement.Officer" };
  assert.equal(provisioningPlan(person).userType, "Member");
  assert.equal(provisioningPlan(person).forceChangePasswordNextSignIn, true);
  assert.throws(() => provisioningPlan({ ...person, upn: "someone_partner.example#EXT#@synthetic.example" }), /member user/);
  assert.throws(() => provisioningPlan({ ...person, role: "Global.Administrator" }), /--role/);
});
