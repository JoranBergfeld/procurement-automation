import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

async function workspace(run) {
  const server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
    cwd: root, env: { ...process.env, PORT: "0", HARNESS_PORT: "0", CASE_DB: ":memory:" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    const [chunk] = await once(server.stdout, "data");
    await run(`http://127.0.0.1:${JSON.parse(chunk.toString()).harness_port}`);
  } finally {
    server.kill();
    await once(server, "exit");
  }
}

async function request(base, path, identity, data) {
  const login = await fetch(`${base}/login?identity=${encodeURIComponent(identity)}`, { redirect: "manual" });
  const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? `mock_session=${identity}`;
  const member = new URL(path, base).searchParams.get("member");
  let memberToken;
  if (path.startsWith("/gateway/") && member) {
    const issued = await fetch(`${base}/mock/xroad-token?member=${encodeURIComponent(member)}`, { headers: { cookie } });
    if (issued.ok) memberToken = (await issued.json()).token;
  }
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(memberToken ? { "x-mock-xroad-token": memberToken } : {}), ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined, redirect: "manual",
  });
}

test("supplier grants are scoped to a registered agent, member, tender and action", async () => {
  await workspace(async (base) => {
    const scope = { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" };
    const gateway = (tender, member = "org-amber-pine", identity = scope.subject) =>
      request(base, `/gateway/cases/${tender}?member=${member}`, identity);
    assert.equal((await gateway(scope.case)).status, 403);
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
    const allowed = await gateway(scope.case);
    assert.equal(allowed.status, 200);
    assert.match(await allowed.text(), /SYNTH-amber-private-offer-7f2c91/);
    assert.equal((await gateway("tender-amber-29")).status, 403);
    assert.equal((await gateway("tender-silver-44")).status, 403);
    assert.equal((await gateway(scope.case, "org-silver-birch")).status, 403);
    assert.equal((await gateway(scope.case, "org-amber-pine", "agent-silver-birch-01")).status, 403);
    assert.equal((await gateway(scope.case, "org-amber-pine", "forged-token")).status, 403);
  });
});

test("revocation blocks new and queued case edits but preserves a completed edit", async () => {
    await workspace(async (base) => {
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "edit-case" };
      const post = (path, identity, data = scope) => request(base, path, identity, data);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/edit", "officer-cedar", { version: "case-cedar-41-REQ-V1", quantity: "11" })).status, 303);
      assert.equal((await post("/access/queue", "officer-cedar", { case: scope.case, version: "case-cedar-41-REQ-V2", quantity: "12" })).status, 303);
      assert.equal((await post("/access/revoke", "admin-river")).status, 403);
      assert.equal((await post("/access/revoke", "admin-cedar")).status, 303);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/access/release", "officer-cedar", { id: "1" })).status, 403);
      assert.equal((await post("/access/revoke", "admin-cedar")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/edit", "officer-cedar", { version: "case-cedar-41-REQ-V2", quantity: "13" })).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.equal(audit.queue[0].result, "denied-revoked");
      assert.equal(audit.queue[0].commit_state, "not-applied");
      assert.ok(audit.events.find((event) => event.event === "revoke" && event.result === "revoked").created_at);
      assert.equal(audit.events.find((event) => event.event === "completed-case-edit").result, "retained");
  });
});

test("self-granted approval needs a different administrator and case separation is enforced", async () => {
    await workspace(async (base) => {
      const self = { subject: "admin-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "approve-case" };
      const post = (path, identity, data = self) => request(base, path, identity, data);
      assert.equal((await post("/access/grants", "admin-cedar")).status, 303);
      assert.equal((await post("/access/approve-grant", "admin-cedar")).status, 403);
      assert.equal((await post("/access/approve-grant", "admin-river")).status, 403);
      assert.equal((await post("/access/grants", "admin-cedar-second")).status, 403);
      assert.equal((await post("/cases/case-cedar-41/approve", "admin-cedar", { version: "case-cedar-41-REQ-V1" })).status, 403);
      assert.equal((await post("/access/approve-grant", "admin-cedar-second")).status, 303);
      assert.equal((await post("/cases/case-cedar-41/approve", "admin-cedar", { version: "case-cedar-41-REQ-V1" })).status, 303);
      const conflict = { ...self, subject: "reviewer-cedar", action: "award-approver" };
      assert.equal((await post("/access/grants", "admin-cedar", conflict)).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.ok(audit.events.some((event) => event.event === "grant" && event.result === "awaiting-independent-approval"));
      assert.ok(audit.events.some((event) => event.event === "approve-grant" && event.result === "rejected"));
      assert.ok(audit.events.some((event) => event.event === "approve-grant" && event.actor === "admin-cedar-second" && event.result === "approved"));
      assert.ok(audit.events.some((event) => event.subject === "reviewer-cedar" && event.reason === "case-separation-rule"));
  });
});

test("an organisation administrator onboards a fictional agent and can revoke its scoped portal access", async () => {
  await workspace(async (base) => {
    const person = { subject: "agent-amber-new", organisation: "org-amber-pine", kind: "agent" };
    assert.equal((await request(base, "/access/people", "admin-river", person)).status, 403);
    assert.equal((await request(base, "/access/people", "admin-amber-pine", person)).status, 303);
    const scope = { ...person, case: "tender-amber-17", action: "view-case" };
    assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
    assert.equal((await request(base, "/gateway/cases/tender-amber-17?member=org-amber-pine", person.subject)).status, 200);
    assert.equal((await request(base, "/access/revoke", "admin-amber-pine", scope)).status, 303);
    assert.equal((await request(base, "/gateway/cases/tender-amber-17?member=org-amber-pine", person.subject)).status, 403);
    assert.equal((await request(base, "/supplier/cases/tender-amber-17", "supplier-silver-birch")).status, 403);
  });
});

test("administration and case work are accessible through scoped product pages", async () => {
    await workspace(async (base) => {
      const adminPage = await request(base, "/access", "admin-cedar");
      assert.equal(adminPage.status, 200);
      assert.match(await adminPage.text(), /Grant assignment/);
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "view-case" };
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-cedar")).status, 403);
      assert.equal((await request(base, "/access/grants", "admin-cedar", scope)).status, 303);
      assert.match(await (await request(base, "/cases/case-cedar-41", "officer-cedar")).text(), /Synthetic Cedar case/);
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-case-001")).status, 403);
      assert.equal((await request(base, "/access/audit", "officer-cedar")).status, 403);
      assert.equal((await request(base, "/access/grants", "admin-amber-pine", {
        subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "approve-case",
      })).status, 403);
  });
});

test("mock tokens are validated and do not accept a client-supplied identity or role", async () => {
    await workspace(async (base) => {
      const login = await fetch(`${base}/login?identity=agent-amber-pine-01`, { redirect: "manual" });
      const cookie = login.headers.get("set-cookie").split(";")[0];
      assert.notEqual(cookie, "mock_session=agent-amber-pine-01");
      const forged = await fetch(`${base}/access`, { headers: { cookie: "mock_session=admin-cedar" } });
      assert.equal(forged.status, 403);
      const tampered = await fetch(`${base}/access`, { headers: { cookie: `${cookie}admin` } });
      assert.equal(tampered.status, 403);
      const valid = await fetch(`${base}/access`, { headers: { cookie, "x-role": "administrator" } });
      assert.equal(valid.status, 200);
      assert.equal((await fetch(`${base}/access/audit`, { headers: { cookie, "x-role": "administrator" } })).status, 403);
  });
});

test("the gateway requires a stub-issued member credential, not an asserted member", async () => {
    await workspace(async (base) => {
      const scope = { subject: "agent-amber-pine-01", organisation: "org-amber-pine", case: "tender-amber-17", action: "view-case" };
      assert.equal((await request(base, "/access/grants", "admin-amber-pine", scope)).status, 303);
      const login = await fetch(`${base}/login?identity=${scope.subject}`, { redirect: "manual" });
      const cookie = login.headers.get("set-cookie").split(";")[0];
      assert.equal((await fetch(`${base}/gateway/cases/tender-amber-17?member=org-amber-pine`, { headers: { cookie } })).status, 403);
      const issued = await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie } });
      const { token } = await issued.json();
      assert.equal((await fetch(`${base}/gateway/cases/tender-amber-17`, { headers: { cookie, "x-mock-xroad-token": token } })).status, 200);
  });
});

test("revoked assignments remain revoked after a restart", async () => {
    const database = resolve(root, `.access-restart-${process.pid}.sqlite`);
    let server;
    const start = async () => {
      server = spawn(process.execPath, ["src/officer-workspace/server.ts"], {
        cwd: root, env: { ...process.env, PORT: "0", CASE_DB: database }, stdio: ["ignore", "pipe", "inherit"],
      });
      const [chunk] = await once(server.stdout, "data");
      return `http://127.0.0.1:${JSON.parse(chunk.toString()).port}`;
    };
    const stop = async () => {
      if (server && server.exitCode === null) {
        server.kill();
        await once(server, "exit");
      }
    };
    try {
      let base = await start();
      const scope = { subject: "officer-cedar", organisation: "org-cedar", case: "case-cedar-41", action: "view-case" };
      assert.equal((await request(base, "/access/grants", "admin-cedar", scope)).status, 303);
      assert.equal((await request(base, "/access/revoke", "admin-cedar", scope)).status, 303);
      await stop();
      base = await start();
      assert.equal((await request(base, "/cases/case-cedar-41", "officer-cedar")).status, 403);
      const audit = await (await request(base, "/access/audit", "admin-cedar")).json();
      assert.ok(audit.events.some((event) => event.event === "revoke" && event.result === "revoked"));
    } finally {
      await stop();
      await rm(database, { force: true });
    }
});
