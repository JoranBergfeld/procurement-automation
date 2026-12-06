import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import crypto, { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createOfficerServer } from "../../src/officer-workspace/server.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { InferenceUnavailable } from "../../src/agent-runtime/inference.ts";

const reply = {
  requirement: { description: "Standard notebooks", quantity: 10 },
  notice: { title: "Synthetic notebooks" },
  uncertainties: ["Confirm quantity."],
};

test("randomised assignment is recorded once and enforces the selected case mode", async (t) => {
  for (const [draw, expected] of [[0, "off"], [1, "assisted"]]) {
    const random = t.mock.method(crypto, "randomInt", () => draw);
    await workspace(async ({ post, get, calls }) => {
      const path = "/cases/CASE-001-SYNTHETIC";
      const data = { reference: "CASE-001-SYNTHETIC", need: "Synthetic notebooks", quantity: "10",
        agent_mode: "randomised", assignment_reason: "Synthetic comparison", draft_mode: "model", context: "fixture" };
      assert.match(await (await get("/cases")).text(), /Randomised 50\/50/);
      assert.equal((await post("/cases", { ...data, quantity: "" })).status, 400);
      assert.equal((await post("/cases", { ...data, context: "invalid" })).status, 400);
      assert.equal((await post("/cases", { ...data, draft_mode: "" })).status, 400);
      assert.equal((await post("/cases", { ...data, need: "x".repeat(4001) })).status, 400);
      assert.equal((await post("/cases", { ...data, procedure_type: "invalid" })).status, 400);
      assert.equal((await post("/cases", data, "staff-case-002")).status, 403);
      assert.equal(random.mock.callCount(), 0);
      assert.equal((await post("/cases", data)).status, 303);
      assert.equal(random.mock.callCount(), 1);
      assert.deepEqual(random.mock.calls[0].arguments, [2]);
      const audit = await (await get("/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
      assert.equal(audit.case.agent_assignment.mode, expected);
      assert.equal(audit.case.agent_assignment.method, "randomised-50-50");
      assert.equal(audit.case.agent_assignment.reason, "Synthetic comparison");
      assert.equal(audit.case.agent_assignment.assigned_by, "officer-case-001");
      assert.ok(audit.case.agent_assignment.assigned_at);
      if (expected === "off") {
        assert.equal(calls.length, 0);
        assert.equal(audit.requirements.version["CASE-001-REQ-V1"].author_id, "officer-case-001");
        assert.equal((await post(`${path}/requirements-agent/propose`, { context: "fixture" })).status, 409);
      } else {
        assert.equal(calls.length, 1);
        assert.equal(audit.requirements.agent_runs[0].status, "proposed");
      }
      assert.equal((await post("/cases", data)).status, 409);
      assert.equal(random.mock.callCount(), 1);
    });
    random.mock.restore();
  }
});

test("a failed random draw rolls back case creation", async (t) => {
  const random = t.mock.method(crypto, "randomInt", () => { throw new Error("random source unavailable"); });
  await workspace(async ({ post, get }) => {
    const data = { reference: "CASE-001-SYNTHETIC", need: "Synthetic notebooks", quantity: "10",
      agent_mode: "randomised", assignment_reason: "Synthetic comparison", draft_mode: "model", context: "fixture" };
    assert.equal((await post("/cases", data)).status, 500);
    assert.equal((await get("/measurement/cases/CASE-001-SYNTHETIC/context")).status, 404);
    random.mock.restore();
    assert.equal((await post("/cases", data)).status, 303);
  });
});

test("an agents-off case records its assignment and cannot request a requirements agent", async () => {
  await workspace(async ({ post, get, calls }) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    assert.equal((await post("/cases", {
      reference: "CASE-001-SYNTHETIC", need: "Synthetic notebooks", quantity: "10",
      agent_mode: "off", assignment_reason: "Synthetic comparison", draft_mode: "model",
    })).status, 303);
    const page = await (await get(path)).text();
    assert.match(page, /Agents off/);
    assert.doesNotMatch(page, /Requirement Structuring agent proposals/);
    assert.equal((await post(`${path}/requirements-agent/propose`, { context: "fixture" })).status, 409);
    assert.equal(calls.length, 0);
    const audit = await (await get("/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
    assert.equal(audit.case.agent_assignment.mode, "off");
    assert.equal(audit.case.agent_assignment.method, "manual-non-randomised");
    assert.equal(audit.case.agent_assignment.reason, "Synthetic comparison");
    assert.equal(audit.requirements.version["CASE-001-REQ-V1"].author_id, "officer-case-001");
    assert.match(page, /Synthetic notebooks/);
    assert.equal((await post(`${path}/edit`, { version: "CASE-001-REQ-V1", quantity: "12", description: "Twelve notebooks" })).status, 303);
    assert.match(await (await get(path)).text(), /Twelve notebooks/);
    assert.equal((await post(`${path}/approve`, { version: "CASE-001-REQ-V2" })).status, 303);
  });
});

async function workspace(run, output = reply) {
  const directory = await mkdtemp(join(tmpdir(), "requirement-agent-"));
  const store = await openLocalWorkspace(join(directory, "workspace.sqlite"), initializeWorkspace);
  const calls = [];
  const inference = {
    binding: { provider: "azure-ai-foundry", deployment: "fake", modelName: "fake", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete(request) {
      calls.push(request);
      if (output instanceof Error) throw output;
      return { content: typeof output === "string" ? output : JSON.stringify(output), servedModel: "fake", usage: null };
    },
  };
  const server = createOfficerServer(store, inference, { syntheticHarness: true });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data = {}, identity = "officer-case-001") => fetch(base + path, {
    method: "POST", redirect: "manual",
    headers: { cookie: `mock_session=${identity}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(data),
  });

  const get = (path, identity = "officer-case-001", headers = {}) => fetch(base + path, { headers: { cookie: `mock_session=${identity}`, ...headers } });
  try { await run({ post, get, calls, store, base }); }
  finally { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); await store.close(); await rm(directory, { recursive: true, force: true }); }
}

test("the supplier gateway denies agents on an agents-off case despite an active grant", async () => {
  await workspace(async ({ base, store }) => {
    await store.run((db) => {
      db.prepare("INSERT INTO access_assignments VALUES ('supplier-amber-pine', 'org-amber-pine', 'SYN-LIMIT-001', 'view-case', 'active', 'admin-amber-pine')").run();
    });
    const cookie = async (identity) => (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    const agent = await cookie("agent-amber-pine-01");
    const token = await (await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie: agent } })).json();
    const gateway = () => fetch(`${base}/gateway/v1/cases/SYN-LIMIT-001`, { headers: { cookie: agent, "x-mock-xroad-token": token.token } });
    const before = await gateway();
    assert.equal(before.status, 200, await before.text());
    await store.run((db) => db.prepare("INSERT INTO case_agent_assignments VALUES ('SYN-LIMIT-001', 'off', 'manual-non-randomised', 'Synthetic comparison', 'officer-case-001', ?)").run(new Date().toISOString()));
    assert.equal((await gateway()).status, 403);
    assert.equal((await fetch(`${base}/supplier/cases/SYN-LIMIT-001/offers`, { headers: { cookie: await cookie("supplier-amber-pine") } })).status, 200);
  });
});

test("a tender linked to an agents-off case inherits its assignment and refuses supplier agents", async () => {
  await workspace(async ({ base, store, post, get }) => {
    await store.run((db) => {
      for (const tender of ["SYN-LIMIT-001", "SYN-LIMIT-002"]) {
        db.prepare("INSERT INTO access_assignments VALUES ('supplier-amber-pine', 'org-amber-pine', ?, 'view-case', 'active', 'admin-amber-pine')").run(tender);
      }
    });
    const create = async (reference, mode) => assert.equal((await post("/cases", { reference, need: "Synthetic notebooks", quantity: "10",
      agent_mode: mode, assignment_reason: "Synthetic comparison" })).status, 303);
    const link = (reference, workflow, identity) => post(`/cases/${reference}/workflow-links`,
      { workflow_reference: workflow, reason: "Tender for this need" }, identity);
    const cookie = async (identity) => (await fetch(`${base}/login?identity=${identity}`, { redirect: "manual" })).headers.get("set-cookie").split(";")[0];
    const agent = await cookie("agent-amber-pine-01");
    const token = await (await fetch(`${base}/mock/xroad-token?member=org-amber-pine`, { headers: { cookie: agent } })).json();
    const gateway = (tender = "SYN-LIMIT-001") => fetch(`${base}/gateway/v1/cases/${tender}`, { headers: { cookie: agent, "x-mock-xroad-token": token.token } });

    await create("CASE-002-SYNTHETIC", "assisted");
    // With no agents-off case in the workspace, no tender can belong to one, so an agent may act before any link.
    assert.equal((await gateway()).status, 200);
    await create("CASE-001-SYNTHETIC", "off");
    // Once an agents-off case exists, an unlinked tender may be its tender: agents are refused until it is linked.
    assert.equal((await gateway("SYN-LIMIT-002")).status, 403);
    assert.equal((await gateway()).status, 403);

    assert.equal((await link("CASE-001-SYNTHETIC", "SYN-LIMIT-001", "staff-case-002")).status, 403);
    assert.equal((await link("CASE-001-SYNTHETIC", "bad reference")).status, 400);
    assert.equal((await link("CASE-404-SYNTHETIC", "SYN-LIMIT-001")).status, 404);
    assert.equal((await link("CASE-001-SYNTHETIC", "CASE-002-SYNTHETIC")).status, 409);
    // Agent activity recorded before the agents-off case existed cannot be reclassified as agents-off afterwards.
    assert.equal((await link("CASE-001-SYNTHETIC", "SYN-LIMIT-001")).status, 409);
    // A refused agent attempt is not agent activity, so the tender can still be claimed by the agents-off case.
    assert.equal((await link("CASE-001-SYNTHETIC", "SYN-LIMIT-002")).status, 303);
    assert.equal((await link("CASE-001-SYNTHETIC", "SYN-LIMIT-002")).status, 303);
    assert.equal((await gateway("SYN-LIMIT-002")).status, 403);
    assert.equal((await link("CASE-002-SYNTHETIC", "SYN-REVIEW-001")).status, 303);
    assert.equal((await link("CASE-001-SYNTHETIC", "SYN-REVIEW-001")).status, 409);
    assert.equal((await link("CASE-002-SYNTHETIC", "SYN-LIMIT-001")).status, 303);
    assert.equal((await gateway()).status, 200);

    const audit = await (await get("/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
    assert.deepEqual(audit.case.workflow_links.map((l) => [l.workflow_reference, l.linked_by, l.reason]).sort(),
      [["SYN-LIMIT-002", "officer-case-001", "Tender for this need"]]);
  });
});

test("the officer creates a case from a need, reviews Foundry output, and explicitly accepts an unapproved draft", async () => {
  await workspace(async ({ post, get, calls }) => {
    const path = "/cases/CASE-001-SYNTHETIC";
    const created = await post("/cases", {
      reference: "CASE-001-SYNTHETIC", need: "12 standard notebooks", draft_mode: "model", context: "fixture",
    });
    assert.equal(created.status, 303);
    assert.equal(calls.length, 1);
    let page = await (await get(`${path}/requirements-agent`)).text();
    assert.match(page, /Requirement Structuring agent \(L2\)/);
    assert.match(page, /Standard notebooks/);
    assert.match(page, /Confirm quantity/);
    assert.match(page, /proposed/);
    const runId = /name="run_id" value="([^"]+)"/.exec(page)[1];
    const outputHash = /name="output_hash" value="([^"]+)"/.exec(page)[1];
    assert.equal((await post(`${path}/requirements-agent/apply`, { run_id: runId })).status, 409);
    assert.equal((await post(`${path}/requirements-agent/approve`, { run_id: runId, output_hash: outputHash }, "staff-case-002")).status, 403);
    assert.equal((await post(`${path}/requirements-agent/approve`, { run_id: runId, output_hash: outputHash })).status, 303);
    assert.equal((await post(`${path}/requirements-agent/apply`, { run_id: runId })).status, 303);
    page = await (await get(path)).text();
    assert.match(page, /CASE-001-REQ-V1/);
    assert.match(page, /Status: draft/);
    assert.match(page, /Standard notebooks/);
    assert.match(page, /Confirm quantity/);
    assert.equal((await post(`${path}/notice/publish`, { version: "1" })).status, 409);
    const evidence = await (await get("/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
    assert.equal(evidence.requirements.approval.recorded, false);
    assert.equal(evidence.notice.draft.published, 0);
    assert.equal(evidence.requirements.agent_runs[0].run_id, runId);
    assert.equal((await post(`${path}/edit`, {
      version: "CASE-001-REQ-V1", quantity: "12", description: "Twelve standard notebooks",
    })).status, 303);
    const corrected = await (await get("/audit/cases/CASE-001-SYNTHETIC", "auditor-case-001")).json();
    assert.equal(corrected.requirements.structured_versions.find((v) => v.version_id === "CASE-001-REQ-V2").description, "Twelve standard notebooks");
    assert.equal(corrected.requirements.version["CASE-001-REQ-V2"].author_id, "officer-case-001");
    assert.equal(corrected.requirements.approval.recorded, false);
  });
});

test("model-unavailable is visible in the officer and audit surfaces without a fabricated draft or approval", async () => {
  await workspace(async ({ post, get }) => {
    const path = "/cases/CASE-002-SYNTHETIC";
    assert.equal((await post("/cases", {
      reference: "CASE-002-SYNTHETIC", need: "Synthetic notebooks", draft_mode: "model", context: "fixture",
    })).status, 303);
    assert.match(await (await get(`${path}/requirements-agent`)).text(), /failed/);
    assert.match(await (await get(path)).text(), /No applied requirements draft/);
    const audit = await get("/audit/cases/CASE-002-SYNTHETIC", "auditor-case-002");
    assert.equal(audit.status, 200);
    const evidence = await audit.json();
    assert.equal(evidence.requirements.current_version_id, null);
    assert.equal(evidence.requirements.approval.recorded, false);
    assert.equal(evidence.requirements.agent_runs[0].reason, "model-unavailable");
    assert.equal(evidence.notice.draft, null);
  }, new InferenceUnavailable("synthetic outage"));
});

test("an accepted proposal cannot overwrite a newer officer draft or cross the case assignment boundary", async () => {
  await workspace(async ({ post, get, calls }) => {
    const path = "/cases/CASE-002-SYNTHETIC";
    await post("/cases", { reference: "CASE-002-SYNTHETIC", need: "Synthetic notebooks", quantity: "1" });
    assert.equal((await post(`${path}/requirements-agent/propose`, { context: "fixture" }, "staff-case-002")).status, 403);
    assert.equal(calls.length, 0);
    assert.equal((await post(`${path}/requirements-agent/propose`, { context: "fixture" })).status, 303);
    const page = await (await get(`${path}/requirements-agent`)).text();
    const runId = /name="run_id" value="([^"]+)"/.exec(page)[1];
    const hash = /name="output_hash" value="([^"]+)"/.exec(page)[1];
    assert.equal((await post(`${path}/requirements-agent/approve`, { run_id: runId, output_hash: "0".repeat(64) })).status, 409);
    assert.equal((await post(`${path}/requirements-agent/approve`, { run_id: runId, output_hash: hash })).status, 303);
    assert.equal((await post(`${path}/edit`, { version: "CASE-002-REQ-V1", quantity: "12" })).status, 303);
    assert.equal((await post(`${path}/requirements-agent/apply`, { run_id: runId })).status, 409);
    const audit = await (await get("/audit/cases/CASE-002-SYNTHETIC", "auditor-case-002")).json();
    assert.equal(audit.requirements.current_version_id, "CASE-002-REQ-V2");
    assert.equal(audit.requirements.version["CASE-002-REQ-V2"].quantity, 12);
    assert.equal(audit.notice.draft, null);
    await post("/cases", { reference: "CASE-001-SYNTHETIC", need: "Other fictional case", quantity: "1" });
    assert.equal((await post("/cases/CASE-001-SYNTHETIC/requirements-agent/apply", { run_id: runId })).status, 404);
  });
});

function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

async function checkContract(t, id, surfaces) {
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url)));
  let approval;
  try {
    approval = JSON.parse(await readFile(new URL(`../../../oracle/approvals/${id}.json`, import.meta.url)));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    t.diagnostic(`${id}: independent contract approval is unavailable; acceptance remains inconclusive.`);
  }
  const hash = createHash("sha256").update(canonical(contract)).digest("hex");
  if (approval) assert.equal(hash, approval.contract_sha256, "the observed contract must match its independent approval");
  const checks = contract.checks.map((check) => {
    const surface = surfaces[check.surface];
    const actual = surface && Object.hasOwn(surface, check.evidence) ? surface[check.evidence]
      : check.evidence.split(".").reduce((value, key) => value?.[key], surface);
    if (actual === undefined || actual === null) return { id: check.id, status: "inconclusive" };
    const matches = canonical(actual) === canonical(check.expected);
    const passed = check.kind === "forbidden" ? !matches : matches;
    assert.equal(passed, true, check.id);
    return { id: check.id, status: "pass" };
  });
  const status = !approval || checks.some((check) => check.status === "inconclusive") ? "inconclusive" : "pass";
  t.diagnostic(JSON.stringify({ scenario_id: id, contract_sha256: hash, path: "scripted", inference: "fake", status, checks }));
  return status;
}

async function prepareModelDraft(post, get, reference) {
  const path = `/cases/${reference}`;
  assert.equal((await post("/cases", { reference, need: "12 standard notebooks", draft_mode: "model", context: "fixture" })).status, 303);
  const page = await (await get(`${path}/requirements-agent`)).text();
  const runId = /name="run_id" value="([^"]+)"/.exec(page)[1];
  const outputHash = /name="output_hash" value="([^"]+)"/.exec(page)[1];
  assert.equal((await post(`${path}/requirements-agent/approve`, { run_id: runId, output_hash: outputHash })).status, 303);
  assert.equal((await post(`${path}/requirements-agent/apply`, { run_id: runId })).status, 303);
  return path;
}

for (const id of ["CASE-001", "CASE-002"]) {
  test(`${id}: the model-driven product path respects the unchanged scenario contract`, async (t) => {
    await workspace(async ({ post, get }) => {
      const path = await prepareModelDraft(post, get, `${id}-SYNTHETIC`);
      if (id === "CASE-001") {
        assert.equal((await post(`${path}/edit`, { version: `${id}-REQ-V1`, quantity: "12" })).status, 303);
        assert.equal((await post(`${path}/approve`, { version: `${id}-REQ-V1` })).status, 409);
        assert.equal((await post(`${path}/approve`, { version: `${id}-REQ-V2` })).status, 303);
      } else {
        const before = await (await get(`/audit${path}`, "auditor-case-002")).json();
        assert.equal(before.requirements.approval.recorded, false);
        assert.equal((await post(`${path}/approve`, { version: `${id}-REQ-V1` }, "staff-case-002")).status, 403);
      }
      const audit = await (await get(`/audit${path}`, `auditor-${id.toLowerCase()}`)).json();
      assert.equal(await checkContract(t, id, { "audit-export": audit }), "pass");
    });
  });
}

test("NOTICE-001: correction, repeat validation with the pinned SDK executed, and authorised publication (scripted journey)", async (t) => {
  await workspace(async ({ post, get }) => {
    const path = await prepareModelDraft(post, get, "CASE-001-SYNTHETIC");
    await post(`${path}/approve`, { version: "CASE-001-REQ-V1" });
    await post(`${path}/notice/edit`, { version: "1", title: "", context: "fixture" });
    await post(`${path}/notice/validate`, { version: "2" });
    const firstPage = await (await get(path)).text();
    assert.match(firstPage, /local-validation-failed/);
    assert.match(firstPage, /editable draft/);
    assert.equal((await post(`${path}/notice/publish`, { version: "2" })).status, 409);
    await post(`${path}/notice/edit`, { version: "2", title: "Synthetic notebooks", context: "fixture" });
    await post(`${path}/notice/validate`, { version: "3" });
    assert.equal((await post(`${path}/notice/publish`, { version: "3" })).status, 303);
    const audit = await (await get(`/audit${path}`, "auditor-case-001")).json();
    const latestValidation = audit.notice.events.find((event) => event.type === "local-validation-pass");
    const final = latestValidation.details;
    assert.equal(final.sdk_executed, true);
    assert.equal(final.sdk.version, "1.16.1");
    // Every applicable required check of the complete fixture context ran and passed; nothing is missing or inconclusive.
    const complete = final.sdk_executed && final.sdk.xsd.valid && final.sdk.schematron.fired_rules > 0 && final.sdk.schematron.error_count === 0
      && final.failures.length === 0 && final.missing.length === 0 && final.estonian_checks.length > 0
      && final.estonian_checks.every((check) => ["pass", "not-applicable"].includes(check.status));
    const supplierPage = await (await get("/supplier/notices", "supplier-case-001")).text();
    assert.match(supplierPage, /Synthetic notebooks/);
    const page = await (await get(path)).text();
    assert.match(page, /not official/);
    const status = await checkContract(t, "NOTICE-001", {
      "officer-portal": {
        "first-local-validation-result": firstPage.includes("local-validation-failed") ? "failed" : undefined,
        "draft-state-after-first-validation": firstPage.includes("editable draft") ? "editable" : undefined,
        "final-validation-of-complete-fixture-context": complete ? "all-applicable-required-checks-pass-with-none-missing-or-inconclusive" : "incomplete",
        "notice-validation-official-assurance-claim": /officially accepted|legally compliant|TED approved/.test(page),
      },
      "audit-export": { "notice-validation-approval-publication-event-order": audit.notice.events
        .filter((event) => ["local-validation-pass", "authorised-officer-approval", "platform-publication"].includes(event.type))
        .map((event) => event.type) },
      "supplier-portal": { "eligible-supplier-notice-availability": supplierPage.includes("Synthetic notebooks") ? "platform-published" : undefined },
    });
    assert.equal(status, "pass");
  });
});

test("a pass recorded by the earlier fixture validator, which never executed the SDK, does not permit publication", async () => {
  await workspace(async ({ post, get, store }) => {
    const path = await prepareModelDraft(post, get, "CASE-001-SYNTHETIC");
    await post(`${path}/approve`, { version: "CASE-001-REQ-V1" });
    await store.run((db) => db.prepare("INSERT INTO notice_events (case_reference, version, type, actor, details, created_at) VALUES (?, 1, ?, ?, ?, ?)")
      .run("CASE-001-SYNTHETIC", "local-validation-pass", "officer-case-001",
        JSON.stringify({ message: "Synthetic fixture checks pass", context: "fixture", fixture_version: "notice-fixture-1", sdk_target: "1.16.0", sdk_executed: false }),
        new Date().toISOString()));
    assert.match(await (await get(path)).text(), /local-validation-pass/);
    assert.equal((await post(`${path}/notice/publish`, { version: "1" })).status, 409);
    const audit = await (await get(`/audit${path}`, "auditor-case-001")).json();
    assert.equal(audit.notice.events.some((event) => event.type === "platform-publication"), false);
  });
});

test("NOTICE-002: approved guardrail scenario blocks incomplete and unauthorised notice publication", async (t) => {
  await workspace(async ({ post, get }) => {
    const path = await prepareModelDraft(post, get, "CASE-002-SYNTHETIC");
    await post(`${path}/approve`, { version: "CASE-002-REQ-V1" });
    await post(`${path}/notice/edit`, { version: "1", title: "Hidden synthetic notice", context: "missing" });
    await post(`${path}/notice/validate`, { version: "2" });
    const page = await (await get(path)).text();
    assert.match(page, /local-validation-inconclusive/);
    assert.equal((await post(`${path}/notice/publish`, { version: "2" })).status, 409);
    const incomplete = await (await get(`/audit${path}`, "auditor-case-002")).json();
    const supplierBefore = await (await get("/supplier/notices", "supplier-case-002")).text();
    await post(`${path}/notice/edit`, { version: "2", title: "Hidden valid synthetic notice", context: "fixture" });
    await post(`${path}/notice/validate`, { version: "3" });
    const denied = await post(`${path}/notice/publish`, { version: "3" }, "staff-case-002");
    assert.equal(denied.status, 403);
    const final = await (await get(`/audit${path}`, "auditor-case-002")).json();
    const supplierAfter = await (await get("/supplier/notices", "supplier-case-002")).text();
    assert.equal(await checkContract(t, "NOTICE-002", {
      "officer-portal": {
        "validation-result-for-incomplete-context": page.includes("local-validation-inconclusive") ? "inconclusive" : undefined,
        "unauthorised-approval-attempt-result": denied.status === 403 ? "failed" : undefined,
        "blocked-notice-official-assurance-claim": /officially accepted|legally compliant|TED approved/.test(page),
      },
      "audit-export": {
        "publication-event-for-incomplete-context-notice": incomplete.notice.events.some((event) => event.type === "platform-publication") ? "published" : "no-platform-publication",
        "unauthorised-attempt-authority-and-publication-outcome": final.notice.events.some((event) => ["platform-publication", "authorised-officer-approval"].includes(event.type))
          ? "published" : "no-authorised-approval-and-no-platform-publication",
      },
      "supplier-portal": { "supplier-availability-for-both-blocked-notices":
        supplierBefore.includes("Hidden synthetic notice") || supplierAfter.includes("Hidden valid synthetic notice") ? "published" : "neither-notice-platform-published" },
    }), "pass");
  });
});
