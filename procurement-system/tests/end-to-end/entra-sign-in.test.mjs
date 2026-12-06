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
import { negotiationRules } from "../../src/officer-workspace/negotiation-rules.ts";
import { canonical } from "../../src/officer-workspace/evidence-delivery.ts";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { resolveAuthConfig } from "../../src/identity/config.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { fakeProductInference } from "../campaign/support.mjs";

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

test("case-ledger mode never falls back to a local workspace before HTTP integration", async () => {
  const server = await start({ ...entraEnv(), WORKSPACE_STORAGE: "azure-sql-case-ledger" });
  try {
    assert.equal(server.started, undefined);
    assert.match(server.stderr, /Case-ledger HTTP integration is not available/);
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
      version: "CASE-B-REQ-V1", quantity: "3",
    }, asOfficer)).status, 403);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/edit", {
      version: "CASE-A-REQ-V1", quantity: "3",
    }, asOfficer)).status, 303);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/approve", {
      version: "CASE-A-REQ-V2",
    }, asOfficer)).status, 303);
    assert.equal((await server.post(assignment, { case: "CASE-A-SYNTHETIC", action: "revoke" }, asAdmin)).status, 303);
    assert.equal((await server.get("/cases/CASE-A-SYNTHETIC", asOfficer)).status, 403);
    assert.equal((await server.post("/cases/CASE-A-SYNTHETIC/approve", {
      version: "CASE-A-REQ-V2",
    }, asOfficer)).status, 403);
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
