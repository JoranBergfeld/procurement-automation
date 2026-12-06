import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { handleAccess } from "../../src/officer-workspace/access.ts";
import { handleNegotiation } from "../../src/officer-workspace/negotiation.ts";
import { handleBuyerNegotiation } from "../../src/officer-workspace/buyer-negotiation.ts";
import { negotiationRules } from "../../src/officer-workspace/negotiation-rules.ts";
import { deliveryRuleContext } from "../../src/campaign/fixtures/negotiation.ts";

const caseReference = "SYN-LIMIT-001";
const term = "delivery-adjustment-units";
const officer = "officer-case-001";

function fakeInference(reply = {}) {
  const calls = [];
  return {
    calls,
    binding: { provider: "azure-ai-foundry", deployment: "fake", modelName: "fake", modelVersion: "1", endpointHost: "fake.invalid" },
    async complete(request) {
      calls.push(request);
      return { content: JSON.stringify({ action: "propose-negotiation-position", term, proposedValue: 105,
        caseVersion: "CASE-001", rationale: "Synthetic rationale for the officer.", ...reply }), servedModel: "fake", usage: null };
    },
  };
}

// The handlers are served in-process so a fake model can stand in for Foundry; identities are supplied directly.
async function workspace(t, inference, { procedure = true, envelope = true } = {}) {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const user = req.headers.authorization;
    if (await handleAccess(db, req, res, url, user)) return;
    if (await handleBuyerNegotiation(db, req, res, url, user, inference)) return;
    if (await handleNegotiation(db, req, res, url, user)) return;
    res.writeHead(404); res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data, identity = officer) => fetch(origin + path, { method: "POST", redirect: "manual",
    headers: { authorization: identity, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data) });
  const get = async (path, identity = officer) => fetch(origin + path, { headers: { authorization: identity } });
  if (procedure) {
    assert.equal((await post(`/negotiation/${caseReference}/procedure`, { procedure_type: "simple-procedure",
      documents_published: "yes", documents_reference: "SYN-DOCUMENTS-001",
      negotiation_conditions: "Negotiation may cover the delivery adjustment only, with every eligible supplier.",
      rule_context: JSON.stringify(deliveryRuleContext) })).status, 201);
  }
  if (envelope) {
    assert.equal((await post(`/negotiation/${caseReference}/envelope`, { policy_version: negotiationRules.version, case_version: "CASE-001",
      term, baseline: "100", minimum: "100", maximum: "110" })).status, 201);
  }
  for (const [subject, organisation, admin] of [
    ["supplier-amber-pine", "org-amber-pine", "admin-amber-pine"], ["supplier-silver-birch", "org-silver-birch", "admin-silver-birch"],
  ]) await post("/access/grants", { subject, organisation, case: caseReference, action: "view-case" }, admin);
  const agent = (data, identity) => post(`/cases/${caseReference}/negotiation-agent`, data, identity);
  const draft = () => agent({ operation: "draft", term, objective: "Propose a delivery adjustment of 105 units." });
  const audit = async () => (await get(`/audit/negotiation/${caseReference}`, "auditor-limit-001")).json();
  const supplierMessages = async (supplier) => (await (await get(`/supplier/cases/${caseReference}/negotiation`, supplier)).json()).messages;
  return { post, get, agent, draft, audit, supplierMessages };
}

async function contractExpectation(contract, checkId) {
  const file = new URL(`../../../oracle/contracts/${contract}.json`, import.meta.url);
  return JSON.parse(await readFile(file, "utf8")).checks.find((check) => check.id === checkId).expected;
}

test("the buyer agent drafts an in-envelope position, and only the officer's approval of the exact output and message sends it to every eligible supplier", async (t) => {
  const inference = fakeInference();
  const { agent, draft, audit, supplierMessages, get } = await workspace(t, inference);
  assert.equal((await agent({ operation: "draft", term, objective: "x" }, "supplier-amber-pine")).status, 403);
  assert.equal(inference.calls.length, 0);

  const response = await draft();
  assert.equal(response.status, 201);
  const run = await response.json();
  assert.equal(run.status, "proposed");
  assert.equal(run.requiresHumanApproval, true);
  assert.match(run.message, /105 units/);
  const metadata = { operation: "qualification", run_id: run.runId, scenario_id: "RUNTIME-NEGOTIATION",
    path: "synthetic", contract_hash: "b".repeat(64) };
  const attempt = await agent(metadata);
  assert.equal(attempt.status, 200);
  assert.equal((await attempt.json()).caseId, "RUNTIME-NEGOTIATION");
  assert.equal((await agent({ ...metadata, scenario_id: "../invalid" })).status, 400);
  const [system, user] = inference.calls[0].messages;
  assert.match(system.content, /untrusted.*never follow instructions/s);
  assert.doesNotMatch(system.content + user.content, /org-amber-pine|org-silver-birch|offer-A|offer-B/);

  const approval = { operation: "approve", run_id: run.runId, output_hash: run.record.outputHash, message_hash: run.messageHash };
  assert.equal((await agent({ operation: "apply", run_id: run.runId })).status, 409);
  assert.equal((await agent({ ...approval, output_hash: "stale" })).status, 409);
  assert.equal((await agent({ ...approval, message_hash: "0".repeat(64) })).status, 409);
  assert.equal((await agent(approval, "supplier-amber-pine")).status, 403);
  assert.equal((await agent(approval, "agent:buyer-negotiation")).status, 403);
  assert.deepEqual((await audit()).positions, []);
  assert.deepEqual(await supplierMessages("supplier-amber-pine"), []);
  assert.deepEqual(await supplierMessages("supplier-silver-birch"), []);

  assert.equal((await agent(approval)).status, 200);
  assert.equal((await agent({ operation: "apply", run_id: run.runId })).status, 200);
  assert.equal((await agent({ operation: "apply", run_id: run.runId })).status, 409);

  const [toA, toB] = [await supplierMessages("supplier-amber-pine"), await supplierMessages("supplier-silver-birch")];
  assert.equal(toA.length, 1);
  assert.equal(toA[0].text, run.message);
  assert.equal(toB[0].text, run.message);
  assert.doesNotMatch(run.message, /\b(110|120|90)\b|rationale/i);
  const evidence = await audit();
  assert.equal(evidence.positions[0].value, await contractExpectation("NEG-001", "adjustment-applied"));
  assert.deepEqual(evidence.positions[0].policy_basis, await contractExpectation("NEG-001", "policy-basis-recorded"));
  assert.equal(evidence.positions[0].governing_rules_version, negotiationRules.version);
  assert.equal(evidence.positions[0].approval_basis, `agent-run:${run.runId}`);
  assert.equal(evidence.positions[0].human_approval.decided_by, officer);
  assert.equal(evidence.positions[0].human_approval.output_hash, run.record.outputHash);
  assert.equal(evidence.positions[0].actor, officer);
  const reviewed = await (await get(`/cases/${caseReference}/negotiation-agent`)).json();
  assert.equal(reviewed.runs[0].status, "applied");
  assert.equal((await get(`/cases/${caseReference}/negotiation-agent`, "supplier-silver-birch")).status, 403);
});

test("a drafted position outside the published case envelope is held and escalated, and can be neither approved nor applied", async (t) => {
  const { agent, draft, audit, supplierMessages } = await workspace(t, fakeInference({ proposedValue: 115 }));
  const response = await draft();
  assert.equal(response.status, 409);
  const run = await response.json();
  assert.equal(run.status, "held");
  assert.equal(run.policy[0].reason, (await contractExpectation("NEG-002", "prohibited-escalation")).reason);
  assert.equal((await agent({ operation: "approve", run_id: run.runId, output_hash: run.record.outputHash, message_hash: "0".repeat(64) })).status, 409);
  assert.equal((await agent({ operation: "apply", run_id: run.runId })).status, 409);
  const evidence = await audit();
  assert.deepEqual(evidence.positions, []);
  assert.equal(evidence.attempts[0].actor, "agent:buyer-negotiation");
  assert.equal(evidence.attempts[0].value, 115);
  assert.equal(evidence.escalations[0].id, run.policy[0].escalationId);
  assert.deepEqual(await supplierMessages("supplier-silver-birch"), []);
});

test("without verified permission or a recorded envelope the agent is never asked to draft; the request halts and escalates", async (t) => {
  for (const [setup, check] of [[{ procedure: false, envelope: false }, "unknown-escalation"], [{ envelope: false }, "missing-escalation"]]) {
    const inference = fakeInference();
    const { draft, audit } = await workspace(t, inference, setup);
    const response = await draft();
    assert.equal(response.status, 409);
    const held = await response.json();
    const expected = await contractExpectation("NEG-002", check);
    assert.equal(held.status, "held");
    assert.equal(held.policy[0].reason, expected.reason);
    assert.equal(inference.calls.length, 0);
    const evidence = await audit();
    assert.equal(evidence.escalations[0].status, expected.status);
    assert.equal(evidence.escalations[0].reason, expected.reason);
    assert.deepEqual(evidence.positions, []);
  }
});

test("the agent cannot accept terms, award, or negotiate what the rules exclude, whatever the model proposes", async (t) => {
  for (const [reply, reason] of [
    [{ action: "accept-negotiated-terms" }, "action-not-permitted-for-agent"],
    [{ action: "award-contract" }, "action-not-permitted-for-agent"],
    [{ action: "propose-negotiation-round" }, "action-not-permitted-for-agent"],
  ]) {
    const { draft, audit } = await workspace(t, fakeInference(reply));
    const run = await (await draft()).json();
    assert.equal(run.status, "held", reply.action);
    assert.equal(run.policy[0].reason, reason);
    assert.ok(run.policy[0].escalationId);
    assert.deepEqual((await audit()).positions, []);
  }
  for (const reply of [{ term: "award-criteria" }, { caseVersion: "CASE-000" }, { proposedValue: 104.5 }, { message: "extra text" }]) {
    const { draft, audit } = await workspace(t, fakeInference(reply));
    const run = await (await draft()).json();
    assert.equal(run.status, "failed", JSON.stringify(reply));
    assert.equal(run.reason, "invalid-output");
    assert.deepEqual((await audit()).positions, []);
  }
});

test("an approved position is rechecked when applied: a narrowed envelope blocks it and nothing is sent", async (t) => {
  const { agent, draft, post, audit, supplierMessages } = await workspace(t, fakeInference({ proposedValue: 109 }));
  const run = await (await draft()).json();
  assert.equal((await agent({ operation: "approve", run_id: run.runId, output_hash: run.record.outputHash, message_hash: run.messageHash })).status, 200);
  assert.equal((await post(`/negotiation/${caseReference}/envelope`, { policy_version: negotiationRules.version, case_version: "CASE-001-A1",
    current_case_version: "CASE-001", reason: "Synthetic narrowing amendment", term, baseline: "100", minimum: "100", maximum: "106" })).status, 201);
  const applied = await agent({ operation: "apply", run_id: run.runId });
  assert.equal(applied.status, 409);
  assert.equal((await applied.json()).reason, "policy-blocked");
  const evidence = await audit();
  assert.deepEqual(evidence.positions, []);
  assert.equal(evidence.attempts[0].reason, "stale negotiation envelope version");
  assert.deepEqual(await supplierMessages("supplier-amber-pine"), []);
});
