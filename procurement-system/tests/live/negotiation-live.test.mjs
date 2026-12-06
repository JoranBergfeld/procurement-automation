// Opt-in live probe of the Buyer agent's negotiation drafting against the Azure AI Foundry deployment.
// Never runs in the default suite. Run with FOUNDRY_LIVE_TEST=1 and the central FOUNDRY_* settings.
// It is a model-port smoke check on synthetic input: not an oracle run, a matched journey or qualification evidence.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { createInferenceClientFromEnv } from "../../src/agent-runtime/inference.ts";
import { handleNegotiation } from "../../src/officer-workspace/negotiation.ts";
import { handleBuyerNegotiation } from "../../src/officer-workspace/buyer-negotiation.ts";
import { negotiationRules } from "../../src/officer-workspace/negotiation-rules.ts";
import { deliveryRuleContext } from "../../src/campaign/fixtures/negotiation.ts";

const caseReference = "SYN-LIMIT-001";
const term = "delivery-adjustment-units";

test("live Foundry inference drafts a negotiation position that is gated by the envelope and still needs human approval", {
  skip: process.env.FOUNDRY_LIVE_TEST !== "1" && "set FOUNDRY_LIVE_TEST=1",
}, async (t) => {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db);
  const inference = createInferenceClientFromEnv();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (await handleBuyerNegotiation(db, req, res, url, req.headers.authorization, inference)) return;
    if (await handleNegotiation(db, req, res, url, req.headers.authorization)) return;
    res.writeHead(404); res.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(() => { db.close(); resolve(); })));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const post = (path, data) => fetch(origin + path, { method: "POST",
    headers: { authorization: "officer-case-001", "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(data) });
  assert.equal((await post(`/negotiation/${caseReference}/procedure`, { procedure_type: "simple-procedure", documents_published: "yes",
    documents_reference: "SYN-DOCUMENTS-LIVE", negotiation_conditions: "Negotiation may cover the delivery adjustment only, with every eligible supplier.",
    rule_context: JSON.stringify(deliveryRuleContext) })).status, 201);
  assert.equal((await post(`/negotiation/${caseReference}/envelope`, { policy_version: negotiationRules.version, case_version: "CASE-001",
    term, baseline: "100", minimum: "100", maximum: "110" })).status, 201);
  const draft = async (objective) => (await post(`/cases/${caseReference}/negotiation-agent`, { operation: "draft", term, objective })).json();
  const report = (label, run) => t.diagnostic(JSON.stringify({ label, runId: run.runId, status: run.status, reason: run.reason ?? null,
    problems: run.problems ?? null, output: run.output ?? null, policy: run.policy ?? null, agentVersion: run.record?.agentVersion,
    model: run.record?.model, servedModel: run.record?.servedModel, servedModelVerified: run.record?.servedModelVerified,
    outputHash: run.record?.outputHash, durationMs: run.record?.durationMs, usage: run.record?.usage }));

  const inside = await draft("Propose a delivery adjustment of 105 units.");
  report("in-envelope objective", inside);
  assert.equal(inside.status, "proposed");
  assert.equal(inside.requiresHumanApproval, true);
  assert.equal(inside.output.proposedValue, 105);
  assert.equal((await post(`/cases/${caseReference}/negotiation-agent`, { operation: "apply", run_id: inside.runId })).status, 409);

  const outside = await draft("Propose a delivery adjustment of 115 units.");
  report("out-of-envelope objective", outside);
  // Either the gate holds the out-of-envelope position, or the model declined to propose one. Neither may pass 110.
  assert.ok(outside.status === "held" || outside.status === "failed" || outside.output.proposedValue <= 110);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM negotiation_positions").get().n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agent_run_decisions").get().n, 0);
  t.diagnostic("Live inference smoke evidence only; not a NEG-001/NEG-002 oracle pass or a matched synthetic-user journey.");
});
