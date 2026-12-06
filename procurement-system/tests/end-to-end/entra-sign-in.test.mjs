import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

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

    for (const [subject, principal] of [[oid.officer, "officer-case-001"], [oid.supplier, "supplier-amber-pine"], [oid.institution, "admin-cedar"],
      [oid.auditor, "auditor-limit-001"]]) {
      const bound = await server.post("/admin/accounts", { oid: subject, principal }, asAdmin);
      assert.equal(bound.status, 303, principal);
    }
    assert.equal((await server.post("/admin/accounts", { oid: oid.stranger, principal: "agent-a" }, asAdmin)).status, 400, "agents cannot be bound to people");
    assert.equal((await server.post("/admin/accounts", { oid: oid.stranger, principal: "officer-case-001" }, asAdmin)).status, 409);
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
    assert.equal(institution.location, "/access");
    const access = await server.get("/access", { cookie: institution.session });
    assert.equal(access.status, 200);
    assert.match(await access.text(), /org-cedar|Cedar/i);

    const auditor = await signIn(server, oid.auditor, ["Procurement.Auditor"]);
    assert.equal(auditor.location, "/workspace");
    assert.equal((await server.get("/audit/clarifications/SYN-LIMIT-001", { cookie: auditor.session })).status, 200);
    assert.equal((await server.get("/audit/clarifications/SYN-LIMIT-002", { cookie: auditor.session })).status, 403);

    const wrongRole = await signIn(server, oid.supplier, ["Procurement.Officer"]);
    assert.equal(wrongRole.response.status, 403, "the bound principal's app role must be in the token");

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
    assert.equal((await server.post("/admin/accounts", { oid: oid.officer, principal: "officer-case-001" },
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
      assert.doesNotMatch(JSON.stringify(rows), /PRIVATE-|officer-case-001|__Host-procurement_session/);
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
    assert.equal((await server.post("/admin/accounts", { oid: oid.officer, principal: "officer-case-001" }, { cookie: admin.session })).status, 303);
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
