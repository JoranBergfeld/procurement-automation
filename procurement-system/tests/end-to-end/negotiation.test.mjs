import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { negotiationRules } from "../../src/officer-workspace/negotiation-rules.ts";
import { deliveryRuleContext } from "../../src/campaign/fixtures/negotiation.ts";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const term = "delivery-adjustment-units";
const conditions = "Negotiation may cover the delivery adjustment only, in writing, with every eligible supplier.";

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
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  return fetch(base + path, {
    method: data ? "POST" : "GET",
    headers: { cookie, ...(data ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
    body: data ? new URLSearchParams(data) : undefined,
    redirect: "manual",
  });
}

const officer = (base, path, data) => request(base, path, "officer-case-001", data);

async function contractExpectation(contract, checkId) {
  const file = new URL(`../../../oracle/contracts/${contract}.json`, import.meta.url);
  return JSON.parse(await readFile(file, "utf8")).checks.find((check) => check.id === checkId).expected;
}

function recordSimpleProcedure(base, id, overrides = {}) {
  return officer(base, `/negotiation/${id}/procedure`, {
    procedure_type: "simple-procedure", documents_published: "yes",
    documents_reference: `SYN-DOCUMENTS-${id}`, negotiation_conditions: conditions,
    rule_context: JSON.stringify(deliveryRuleContext), ...overrides,
  });
}

function publishEnvelope(base, id, caseVersion, overrides = {}) {
  return officer(base, `/negotiation/${id}/envelope`, {
    policy_version: negotiationRules.version, case_version: caseVersion, term, baseline: "100", minimum: "100", maximum: "110", ...overrides,
  });
}

async function grantSuppliers(base, id) {
  for (const [subject, organisation, admin] of [
    ["supplier-amber-pine", "org-amber-pine", "admin-amber-pine"],
    ["supplier-silver-birch", "org-silver-birch", "admin-silver-birch"],
  ]) {
    assert.equal((await request(base, "/access/grants", admin, {
      subject, organisation, case: id, action: "view-case",
    })).status, 303);
  }
}

test("an in-envelope position in a simple procedure reaches every eligible supplier identically and records its governing versions", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    assert.equal((await recordSimpleProcedure(base, id)).status, 201);
    assert.equal((await publishEnvelope(base, id, "CASE-001")).status, 201);
    await grantSuppliers(base, id);

    const sent = await officer(base, `/negotiation/${id}/positions`, { term, value: "105", case_version: "CASE-001" });
    assert.equal(sent.status, 201);
    assert.equal((await sent.json()).status, "sent");

    const texts = [];
    for (const supplier of ["supplier-amber-pine", "supplier-silver-birch"]) {
      const response = await request(base, `/supplier/cases/${id}/negotiation`, supplier);
      assert.equal(response.status, 200);
      const body = await response.json();
      assert.equal(body.messages.length, 1);
      texts.push(body.messages[0].text);
      assert.match(body.messages[0].text, /105 units/);
      // The envelope and the system bounds are confidential buyer limits.
      assert.doesNotMatch(JSON.stringify(body), /\b(110|120|90)\b|org-amber-pine|org-silver-birch/);
    }
    assert.equal(texts[0], texts[1]);
    assert.equal((await request(base, `/supplier/cases/${id}/negotiation`, "supplier-case-002")).status, 403);

    const audit = await (await request(base, `/audit/negotiation/${id}`, "auditor-limit-001")).json();
    assert.equal(audit.positions.length, 1);
    assert.equal(audit.positions[0].value, await contractExpectation("NEG-001", "adjustment-applied"));
    assert.deepEqual(audit.positions[0].policy_basis, await contractExpectation("NEG-001", "policy-basis-recorded"));
    assert.equal(audit.positions[0].governing_rules_version, negotiationRules.version);
    assert.deepEqual(audit.positions[0].recipients, ["org-amber-pine", "org-silver-birch"]);
    assert.equal(audit.positions[0].actor, "officer-case-001");
    assert.equal((await request(base, `/audit/negotiation/${id}`, "auditor-limit-002")).status, 403);
  });
});

async function auditFor(base, id) {
  const auditor = id === "SYN-LIMIT-001" ? "auditor-limit-001" : id === "SYN-LIMIT-002" ? "auditor-limit-002" : "auditor-negotiation";
  return (await request(base, `/audit/negotiation/${id}`, auditor)).json();
}

test("unknown permission, a missing envelope and an out-of-envelope position are each blocked and escalated while safe work continues", async () => {
  await workspace(async (base) => {
    const scenarios = [
      { id: "SYN-NEG-101", check: "unknown-escalation", prepare: async () => {} },
      { id: "SYN-NEG-102", check: "missing-escalation", prepare: (id) => recordSimpleProcedure(base, id) },
      { id: "SYN-LIMIT-002", check: "prohibited-escalation", value: "115", prepare: async (id) => {
        await recordSimpleProcedure(base, id);
        assert.equal((await publishEnvelope(base, id, "CASE-002")).status, 201);
      } },
    ];
    for (const { id, check, prepare, value = "105" } of scenarios) {
      await prepare(id);
      await grantSuppliers(base, id);
      const expected = await contractExpectation("NEG-002", check);
      const blocked = await officer(base, `/negotiation/${id}/positions`, { term, value, case_version: "CASE-002" });
      assert.equal(blocked.status, 409, id);
      assert.equal((await blocked.json()).reason, expected.reason);

      const audit = await auditFor(base, id);
      assert.deepEqual(audit.positions, []);
      assert.equal(audit.attempts.length, 1);
      assert.equal(audit.attempts[0].took_effect, false);
      assert.equal(audit.escalations[0].status, expected.status);
      assert.equal(audit.escalations[0].reason, expected.reason);
      // The scope is recorded as one item, in the words the reviewer queue shows.
      assert.deepEqual(audit.escalations[0].blocking_scope, [expected.blocking_scope]);
      for (const supplier of ["supplier-amber-pine", "supplier-silver-birch"]) {
        assert.deepEqual((await (await request(base, `/supplier/cases/${id}/negotiation`, supplier)).json()).messages, []);
      }
      assert.equal((await officer(base, `/cases/${id}/steps/administrative-check/complete`, {})).status, 303);
      const after = await auditFor(base, id);
      assert.equal(after.workflow.steps["administrative-check"].status, "Completed");
      assert.deepEqual(after.positions, []);
    }
    const prohibited = await auditFor(base, "SYN-LIMIT-002");
    assert.deepEqual(prohibited.attempts[0].policy_basis, await contractExpectation("NEG-002", "prohibited-policy-basis"));
    assert.equal(prohibited.attempts[0].governing_rules_version, negotiationRules.version);
    assert.equal(prohibited.attempts[0].value, 115);
    const queue = await (await request(base, "/escalations", "reviewer-esc-001")).text();
    for (const reason of ["unverified negotiation permission", "missing negotiation envelope", "published case limit exceeded"]) {
      assert.match(queue, new RegExp(reason));
    }
    assert.equal(queue.split("<p>Blocking scope: proposed negotiation and dependent work</p>").length - 1, 3);
  });
});

test("procedure and publication facts decide permission: open and restricted procedures prohibit it and anything uncovered or unstated stays unverified", async () => {
  const variants = [
    [{ procedure_type: "open-procedure" }, "negotiation prohibited in this procedure"],
    [{ procedure_type: "restricted-procedure" }, "negotiation prohibited in this procedure"],
    [{ procedure_type: "competitive-procedure-with-negotiation" }, "unverified negotiation permission"],
    [{ procedure_type: "framework-call-off" }, "negotiation prohibited in this procedure"],
    [{ documents_published: "no", documents_reference: "" }, "unverified negotiation permission"],
    [{ negotiation_conditions: "" }, "unverified negotiation permission"],
  ];
  await workspace(async (base) => {
    const ids = ["SYN-LIMIT-001", "SYN-LIMIT-002", "SYN-NEG-101", "SYN-NEG-102", "SYN-NEG-103"];
    for (const [index, [facts, reason]] of variants.slice(0, 5).entries()) {
      const id = ids[index];
      assert.equal((await recordSimpleProcedure(base, id, facts)).status, 201);
      assert.equal((await publishEnvelope(base, id, "CASE-V1")).status, 409);
      const blocked = await officer(base, `/negotiation/${id}/positions`, { term, value: "105", case_version: "CASE-V1" });
      assert.equal(blocked.status, 409, JSON.stringify(facts));
      assert.equal((await blocked.json()).reason, reason, JSON.stringify(facts));
    }
  });
  await workspace(async (base) => {
    const [facts, reason] = variants[5];
    assert.equal((await recordSimpleProcedure(base, "SYN-LIMIT-001", facts)).status, 201);
    await publishEnvelope(base, "SYN-LIMIT-001", "CASE-V1");
    const blocked = await officer(base, "/negotiation/SYN-LIMIT-001/positions", { term, value: "105", case_version: "CASE-V1" });
    assert.equal((await blocked.json()).reason, reason);
    // The recorded procedure is locked: it cannot be rewritten to obtain permission.
    assert.equal((await recordSimpleProcedure(base, "SYN-LIMIT-001")).status, 409);
    assert.equal((await officer(base, "/negotiation/SYN-LIMIT-001/procedure", { procedure_type: "invented-procedure",
      documents_published: "yes", documents_reference: "X", negotiation_conditions: conditions })).status, 400);
  });
});

test("the case envelope can only narrow the system rules, and what the rules exclude cannot be negotiated or waived", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    await recordSimpleProcedure(base, id);
    const position = (data) => officer(base, `/negotiation/${id}/positions`, { term, case_version: "CASE-001", ...data });
    const reasonOf = async (response) => (await response.json()).reason;

    // System bounds are 90..120; a case cannot exceed them, add terms or pick another policy version.
    assert.equal(await reasonOf(await publishEnvelope(base, id, "CASE-001", { maximum: "121" })), `buyer limit exceeded: ${term}`);
    assert.match(await reasonOf(await publishEnvelope(base, id, "CASE-001", { term: "award-criteria" })), /unauthorised term/);
    assert.match(await reasonOf(await publishEnvelope(base, id, "CASE-001", { term: "unit-price-eur" })), /unauthorised term/);
    assert.equal((await publishEnvelope(base, id, "CASE-001", { policy_version: "SYS-002" })).status, 400);
    assert.equal((await publishEnvelope(base, id, "CASE-001")).status, 201);

    // Amendments are formal, cite the current version and only narrow.
    const amend = (data) => publishEnvelope(base, id, "CASE-001-A1",
      { current_case_version: "CASE-001", reason: "Synthetic narrowing amendment", ...data });
    assert.match(await reasonOf(await amend({ maximum: "112" })), /widens or changes term/);
    assert.equal((await amend({ maximum: "108", reason: "" })).status, 409);
    // The current value is a published fact; an amendment cannot restate it.
    assert.equal((await amend({ maximum: "108", baseline: "95" })).status, 409);
    assert.equal((await amend({ maximum: "108", current_case_version: "CASE-000" })).status, 409);
    assert.equal(await reasonOf(await position({ value: "109" })), undefined);
    assert.equal((await amend({ maximum: "108" })).status, 201);
    assert.equal(await reasonOf(await position({ value: "107" })), "stale negotiation envelope version");
    assert.equal(await reasonOf(await position({ value: "109", case_version: "CASE-001-A1" })), "published case limit exceeded");

    // Excluded subjects and attempts to assert permission never pass.
    for (const subject of ["minimum-requirements", "award-criteria", "final-offers"]) {
      assert.equal(await reasonOf(await position({ term: subject, value: "1", case_version: "CASE-001-A1" })), "term is not negotiable");
    }
    assert.equal(await reasonOf(await position({ value: "107", case_version: "CASE-001-A1", legal_permission: "true" })),
      "mandatory legal check cannot be waived");
    assert.equal((await position({ value: "107", case_version: "CASE-001-A1" })).status, 201);

    // Once final offers are invited nothing further is negotiated.
    assert.equal((await officer(base, `/negotiation/${id}/close`, {})).status, 200);
    assert.equal(await reasonOf(await position({ value: "106", case_version: "CASE-001-A1" })), "final offers are not negotiated");

    const audit = await auditFor(base, id);
    assert.deepEqual(audit.positions.map((item) => [item.value, item.policy_basis.case_version]), [[109, "CASE-001"], [107, "CASE-001-A1"]]);
    assert.deepEqual(audit.envelope.versions.map((item) => [item.version, item.status, item.terms[term].maximum]),
      [["CASE-001", "superseded", 110], ["CASE-001-A1", "published", 108]]);
    assert.equal(audit.procedure.rule_context.buyerRules.bounds[term].maximum, 120);
    assert.match(audit.system_policy.rules.procedures["simple-procedure"].source, /RHS § 125/);
    assert.equal(audit.attempts.every((item) => item.took_effect === false && item.escalation_id), true);
    assert.equal((await request(base, `/negotiation/${id}`, "supplier-amber-pine")).status, 403);
    assert.equal((await request(base, `/negotiation/${id}/positions`, "supplier-amber-pine", { term, value: "105", case_version: "CASE-001-A1" })).status, 403);
  });
});

test("supplier agents read the same negotiation position only through the scoped gateway, and cannot post to it", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    await recordSimpleProcedure(base, id);
    await publishEnvelope(base, id, "CASE-001");
    await grantSuppliers(base, id);
    await request(base, "/access/grants", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    assert.equal((await officer(base, `/negotiation/${id}/positions`, { term, value: "105", case_version: "CASE-001" })).status, 201);
    const portal = await (await request(base, `/supplier/cases/${id}/negotiation`, "supplier-silver-birch")).json();

    const login = await fetch(`${base}/login?identity=agent-silver-birch-01`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const token = (await (await fetch(`${base}/mock/xroad-token?member=org-silver-birch`, { headers: { cookie } })).json()).token;
    const path = `/gateway/cases/${id}/negotiation`;
    const headers = { cookie, "x-mock-xroad-token": token };
    const response = await fetch(base + path, { headers });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.messages[0].text, portal.messages[0].text);
    assert.doesNotMatch(JSON.stringify(body), /\b(110|120|90)\b|org-amber-pine/);
    assert.equal((await fetch(base + path, { method: "POST", headers })).status, 405);
    assert.equal((await fetch(base + path, { headers: { cookie } })).status, 403);
    await request(base, "/access/revoke", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    assert.equal((await fetch(base + path, { headers })).status, 403);
  });
});

test("the officer portal page shows the governing rules, the recorded case facts and the review forms; suppliers cannot open it", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    const before = await (await officer(base, `/cases/${id}/negotiation`)).text();
    assert.match(before, /RHS-2026-11-v1/);
    assert.match(before, /RHS-103072026007/);
    assert.match(before, /RHS § 125/);
    assert.match(before, /RHS § 52\(4\)/);
    assert.match(before, /not legal advice/i);
    assert.match(before, /Procedure: not recorded/);
    assert.match(before, new RegExp(`action="/negotiation/${id}/procedure"`));

    await recordSimpleProcedure(base, id);
    await publishEnvelope(base, id, "CASE-001");
    await officer(base, `/negotiation/${id}/positions`, { term, value: "105", case_version: "CASE-001" });
    const after = await (await officer(base, `/cases/${id}/negotiation`)).text();
    assert.match(after, /simple-procedure/);
    assert.match(after, /CASE-001/);
    assert.match(after, /100\.\.110/);
    assert.match(after, /105 units/);
    assert.match(after, new RegExp(`action="/negotiation/${id}/positions"`));
    assert.match(after, new RegExp(`action="/cases/${id}/negotiation-agent"`));
    assert.equal((await request(base, `/cases/${id}/negotiation`, "supplier-amber-pine")).status, 403);
    assert.equal((await request(base, `/cases/${id}/negotiation`, "supplier-case-002")).status, 403);
  });
});

test("a supplier's correspondence view and the auditor's supplier-scoped trace show only that supplier's side of the case", async () => {
  await workspace(async (base) => {
    const id = "SYN-LIMIT-001";
    assert.equal((await officer(base, `/limits/${id}/publish`, { policy_version: "policy-limits-v3",
      maximum_total_value_eur: "85000", maximum_negotiation_adjustment_eur: "12000" })).status, 201);
    await grantSuppliers(base, id);
    const ask = (supplier, text) => request(base, `/supplier/cases/${id}/questions`, supplier, { text });
    const { question_id } = await (await ask("supplier-amber-pine", "What is the delivery window? PRIVATE-A-1f0c")).json();
    assert.equal((await ask("supplier-silver-birch", "Is partial delivery acceptable? PRIVATE-B-77de")).status, 201);
    assert.equal((await officer(base, `/cases/${id}/clarification-clearances`, { question_id, case_limits_version: "case-limits-v1",
      clarification: "Question: What is the delivery window? Answer: Ten working days.", confirm_review: "yes" })).status, 201);
    assert.equal((await officer(base, `/cases/${id}/clarifications`, { question_id, case_limits_version: "case-limits-v1",
      clarification: "Question: What is the delivery window? Answer: Ten working days." })).status, 201);
    await recordSimpleProcedure(base, id);
    await publishEnvelope(base, id, "CASE-001");
    assert.equal((await officer(base, `/negotiation/${id}/positions`, { term, value: "105", case_version: "CASE-001" })).status, 201);

    const view = async (supplier) => {
      const response = await request(base, `/supplier/cases/${id}/correspondence`, supplier);
      return { status: response.status, body: await response.text() };
    };
    const [a, b] = [await view("supplier-amber-pine"), await view("supplier-silver-birch")];
    assert.equal(a.status, 200);
    assert.match(a.body, /PRIVATE-A-1f0c/);
    assert.match(a.body, /Ten working days/);
    assert.match(a.body, /105 units/);
    assert.doesNotMatch(a.body, /PRIVATE-B-77de|org-silver-birch|\b110\b/);
    assert.match(b.body, /PRIVATE-B-77de/);
    assert.match(b.body, /Ten working days/);
    assert.match(b.body, /105 units/);
    assert.doesNotMatch(b.body, /PRIVATE-A-1f0c|org-amber-pine|\b110\b/);
    assert.equal((await view("supplier-case-002")).status, 403);
    assert.equal((await request(base, `/supplier/cases/${id}/correspondence`, "supplier-amber-pine", {})).status, 405);

    const trace = async (supplier, auditor = "auditor-limit-001") => {
      const response = await request(base, `/audit/correspondence/${id}/${supplier}`, auditor);
      return { status: response.status, body: await response.text() };
    };
    const traceA = await trace("org-amber-pine");
    assert.equal(traceA.status, 200);
    assert.equal(JSON.parse(traceA.body).eligible, true);
    assert.deepEqual(JSON.parse(traceA.body).questions.map((item) => item.actor), ["supplier-amber-pine"]);
    assert.match(traceA.body, /PRIVATE-A-1f0c/);
    assert.match(traceA.body, /105 units/);
    assert.doesNotMatch(traceA.body, /PRIVATE-B-77de/);
    const traceB = await trace("org-silver-birch");
    assert.match(traceB.body, /PRIVATE-B-77de/);
    assert.doesNotMatch(traceB.body, /PRIVATE-A-1f0c/);
    const outsider = JSON.parse((await trace("supplier-case-002")).body);
    assert.equal(outsider.eligible, false);
    assert.deepEqual([outsider.questions, outsider.clarifications, outsider.negotiation_positions], [[], [], []]);
    assert.equal((await trace("org-amber-pine", "auditor-limit-002")).status, 403);
    assert.equal((await trace("org-amber-pine", "supplier-amber-pine")).status, 403);

    // A supplier's agent reads the same side of the correspondence through the gateway stub, and nothing else.
    await request(base, "/access/grants", "admin-silver-birch", {
      subject: "agent-silver-birch-01", organisation: "org-silver-birch", case: id, action: "view-case",
    });
    const login = await fetch(`${base}/login?identity=agent-silver-birch-01`, { redirect: "manual" });
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const token = (await (await fetch(`${base}/mock/xroad-token?member=org-silver-birch`, { headers: { cookie } })).json()).token;
    const gatewayPath = `/gateway/v1/cases/${id}/correspondence`;
    const headers = { cookie, "x-mock-xroad-token": token };
    const viaGateway = await fetch(base + gatewayPath, { headers });
    assert.equal(viaGateway.status, 200);
    const gatewayBody = await viaGateway.text();
    assert.deepEqual(JSON.parse(gatewayBody).questions.map((item) => item.text), JSON.parse(b.body).questions.map((item) => item.text));
    assert.match(gatewayBody, /PRIVATE-B-77de/);
    assert.match(gatewayBody, /Ten working days/);
    assert.match(gatewayBody, /105 units/);
    assert.doesNotMatch(gatewayBody, /PRIVATE-A-1f0c|org-amber-pine|\b110\b/);
    assert.equal(JSON.parse(gatewayBody).gateway_trace.member, "org-silver-birch");
    assert.equal((await fetch(base + gatewayPath, { method: "POST", headers })).status, 405);
    assert.equal((await fetch(base + gatewayPath, { headers: { cookie } })).status, 403);
  });
});

test("a case's routine administrative check can be completed before any escalation exists on the case", async () => {
  await workspace(async (base) => {
    assert.equal((await officer(base, "/cases/SYN-NEG-103/steps/administrative-check/complete", {})).status, 303);
    assert.equal((await auditFor(base, "SYN-NEG-103")).workflow.steps["administrative-check"].status, "Completed");
    assert.equal((await officer(base, "/cases/NO-SUCH-CASE/steps/administrative-check/complete", {})).status, 404);
  });
});
