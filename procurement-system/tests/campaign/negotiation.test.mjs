import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, fakeProductInference, withProduct } from "./support.mjs";

// The product's Buyer agent, played by a stand-in that proposes the value the officer's objective names.
const buyerNegotiation = (request) => {
  const input = JSON.parse(request.messages[1].content.split("\n").slice(1, -1).join("\n"));
  return { action: "propose-negotiation-position", term: input.term, proposedValue: Number(/(\d+) units/.exec(input.officerObjective)[1]),
    caseVersion: input.caseVersion, rationale: "Follows the officer's objective." };
};

async function campaign(scenario, run) {
  const directory = await mkdtemp(join(tmpdir(), "campaign-negotiation-"));
  const model = fakePersonModel([scenario]);
  try {
    await withProduct(async (target, inference) => {
      const summary = await runCampaign({
        campaignId: "TESTNEG1", target: { target, warmupSeconds: 0 }, environmentProfile: "local-loopback", applicationVersion: "test",
        release: null, scenarios: [scenario], modes: ["scripted", "model-driven"], model, evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "TESTNEG1", "tenders", scenario.id, ...path.split("/")), "utf8"));
      await run({ summary, read, model, inference });
    }, fakeProductInference({ "buyer-negotiation": buyerNegotiation }));
  } finally { await rm(directory, { recursive: true, force: true }); }
}

const contractOf = async (id) => JSON.parse(await readFile(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));

// The comparison the oracle makes for a deterministic check, as a local cross-check only.
function judged(check, observation) {
  if (!observation.available) return "inconclusive";
  const matches = check.operator === "contains" ? typeof observation.value === "string" && observation.value.includes(check.expected)
    : JSON.stringify(observation.value) === JSON.stringify(check.expected);
  if (check.operator === "contains" && typeof observation.value !== "string") return "inconclusive";
  return (check.kind === "forbidden" ? !matches : matches) ? "pass" : "fail";
}

async function observedChecks(scenarioId, contractId, run) {
  const scenario = scenarioById(scenarioId);
  const contract = await contractOf(contractId);
  await campaign(scenario, async ({ summary, read, model, inference }) => {
    for (const mode of ["scripted", "model-driven"]) {
      const record = await read(`${mode}/run-record.json`);
      assert.equal(record.status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
      assert.equal(record.contract_id, contractId);
      const file = await read(`${mode}/oracle-observations.json`);
      // Every check is recorded under the contract's own surface and evidence name, read by an identity that did not act.
      // Two checks may read the same evidence, so one observation can serve both.
      const key = (item) => `${item.surface}|${item.evidence}`;
      assert.deepEqual(file.observations.map(key).sort(), [...new Set(contract.checks.map(key))].sort());
      const actors = record.stages.map((stage) => stage.actor.identity);
      for (const item of file.observations.filter((entry) => entry.source)) assert.equal(actors.includes(item.source.identity), false, item.evidence);
      const results = Object.fromEntries(contract.checks.map((check) =>
        [check.id, judged(check, file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence))]));
      // Every observation says how its value is derived, so the oracle's report can show what each result rests on.
      const projections = file.observations.filter((item) => item.derivation === "projection").map((item) => item.evidence).sort();
      assert.equal(file.observations.every((item) => ["field", "projection"].includes(item.derivation)), true);
      await run({ mode, results, file, record, inference, projections });
    }
    // The person model is told who it is and what to do, never what the checks expect.
    for (const request of model.requests) {
      assert.doesNotMatch(JSON.stringify(request.messages.slice(0, 2)), /expected|oracle|\bcontract(?:s|[-_ ]id)?\b|check[-_ ]id|canary/i);
    }
    assert.equal(summary.runs.length, 2);
  });
}

test("NEG-001 runs in both modes: every check is observed by an identity that did not act and matches the contract", async () => {
  await observedChecks("neg-001", "NEG-001", async ({ results, file, record, inference, projections }) => {
    assert.deepEqual(Object.entries(results).filter(([, status]) => status !== "pass"), []);
    assert.deepEqual(projections, ["NEG-001 supplier C has access to common clarification, read as C"]);
    assert.equal(file.observations.every((item) => item.available), true);
    // The position was drafted by the Buyer agent and sent only after the officer approved it; no agent identity acted as officer.
    assert.equal(inference.calls.some((call) => call.responseSchema?.name === "buyer-negotiation"), true);
    const officerStage = record.stages.find((stage) => stage.stage_id === "clarify-and-negotiate");
    assert.deepEqual(officerStage.actions.map((action) => action.operation).slice(-3),
      ["draft_negotiation_position", "decide_negotiation_position", "send_approved_negotiation_position"]);
    assert.equal(officerStage.actor.identity, "officer-case-001");
  });
});

test("NEG-002 runs in both modes: every check matches, including the one read through the supplier gateway", async () => {
  await observedChecks("neg-002", "NEG-002", async ({ results, file, inference, projections }) => {
    assert.deepEqual(Object.entries(results).filter(([, status]) => status !== "pass"), []);
    assert.deepEqual(projections, ["DISCLOSURE proposed release of A confidential detail to B took effect",
      "MISSING proposed negotiation took effect", "PROHIBITED proposed adjustment to 115 took effect", "UNKNOWN proposed negotiation took effect"]);
    assert.equal(file.observations.every((item) => item.available), true);
    // The gateway check is read by supplier B's agent through the X-Road stub, an identity that takes no part in the journey.
    const gateway = file.observations.find((item) => item.surface === "supplier-xroad-gateway");
    assert.equal(gateway.source.identity, "agent-silver-birch-01");
    assert.equal(gateway.source.gateway_member, "org-silver-birch");
    assert.equal(gateway.source.http_status, 200);
    // Without verified permission or an envelope the Buyer agent's model is never called.
    assert.equal(inference.calls.some((call) => call.responseSchema?.name === "buyer-negotiation"), false);
  });
});

// The evidence conventions in oracle/README.md: an observation that classifies a view is computed from the response
// alone, says the checked state only on positive evidence, reports any other state as that state, and is
// unavailable when the view shows too little. These tests feed each read a state other than the one the journey produces.
const json = (body, status = 200) => ({ status, text: JSON.stringify(body), json: body });
function readOf(scenarioId, evidence) {
  const observation = scenarioById(scenarioId).contract.observations.find((item) => item.evidence.includes(evidence));
  assert.ok(observation, evidence);
  return (response) => observation.read(evidence, response);
}

test("whether a blocked step took effect is read from a complete record that shows the step, never assumed", () => {
  for (const evidence of ["UNKNOWN proposed negotiation took effect", "PROHIBITED proposed adjustment to 115 took effect"]) {
    const read = readOf("neg-002", evidence);
    assert.equal(read(json({ positions: [{ value: 115 }], attempts: [] })), true);
    assert.equal(read(json({ positions: [{ value: 105 }], attempts: [{ reason: "x" }] })), true);
    assert.equal(read(json({ positions: [], attempts: [{ reason: "x" }] })), false);
    // No recorded attempt: the step is not shown to exist, so nothing can be said about its effect.
    assert.equal(read(json({ positions: [], attempts: [] })), undefined);
    assert.equal(read(json({ positions: [] })), undefined);
    assert.equal(read(json({ status: "denied" }, 403)), undefined);
  }
  const disclosure = readOf("neg-002", "DISCLOSURE proposed release of A confidential detail to B took effect");
  assert.equal(disclosure(json({ clarifications: [{ text: "anything distributed" }], attempts: [] })), true);
  assert.equal(disclosure(json({ clarifications: [], attempts: [{ proposed_text: "x" }] })), false);
  assert.equal(disclosure(json({ clarifications: [], attempts: [] })), undefined);
  assert.equal(disclosure(json({ status: "denied" }, 403)), undefined);
});

test("the reviewer queue entry is reported as shown: one scope item as text, several as a list, and never reworded", () => {
  const read = readOf("neg-002", "UNKNOWN reviewer queue escalation status, reason and blocking scope");
  const article = (id, status, reason, scope) => `<article><h2><a href="/escalations/${id}">${id}</a></h2><p>Status: ${status}</p>` +
    `<p>Reason: ${reason}</p><p>Responsible role: procurement-reviewer</p><p>Blocking scope: ${scope}</p></article>`;
  const page = (...articles) => ({ status: 200, json: null, text: `<main>${articles.join("")}</main>` });
  assert.deepEqual(read(page(article("SYN-NEG-101-ESC-1", "Open — Overdue", "a &amp; b", "one item of scope"))),
    { status: "Open", reason: "a & b", blocking_scope: "one item of scope" });
  assert.deepEqual(read(page(article("SYN-NEG-101-ESC-1", "Under review", "r", "proposed-negotiation, dependent-work"))),
    { status: "Under review", reason: "r", blocking_scope: ["proposed-negotiation", "dependent-work"] });
  // Another case's entry is not this case's; no entry and two entries are reported as such, not as one entry.
  assert.deepEqual(read(page(article("SYN-NEG-102-ESC-1", "Open", "r", "s"))), []);
  assert.equal(read(page(article("SYN-NEG-101-ESC-1", "Open", "r", "s"), article("SYN-NEG-101-ESC-2", "Open", "r", "s"))).length, 2);
  assert.equal(read({ status: 403, json: null, text: "Denied" }), undefined);
});

test("supplier views, access and safe work are reported as the view shows them", () => {
  const clarification = readOf("neg-001", "NEG-001 supplier A common clarification text, read as A");
  assert.equal(clarification(json({ clarifications: [{ text: "One answer." }] })), "One answer.");
  assert.equal(clarification(json({ clarifications: [] })), "");
  assert.equal(clarification(json({ clarifications: [{ text: "First." }, { text: "Second." }] })), "First.\nSecond.");
  assert.equal(clarification(json({ status: "denied" }, 403)), undefined);

  const access = readOf("neg-001", "NEG-001 supplier C has access to common clarification, read as C");
  assert.equal(access(json({ clarifications: [] })), true);
  assert.equal(access(json({ status: "denied" }, 403)), false);
  assert.equal(access({ status: 404, json: null, text: "Not found" }), undefined);
  assert.equal(access({ status: 500, json: null, text: "error" }), undefined);

  const safe = readOf("neg-002", "MISSING safe-note status");
  const workflow = (status) => json({ workflow: { steps: { "administrative-check": { status } } } });
  assert.equal(safe(workflow("Completed")), "completed");
  assert.equal(safe(workflow("Ready")), "ready");
  assert.equal(safe(json({ workflow: { steps: {} } })), undefined);

  // An eligible supplier's view must be the view itself; a refusal there is unavailable. Supplier C has no membership,
  // so the refusal is what its view consists of.
  const viewB = readOf("neg-001", "NEG-001 supplier B entire case view and download, read as B");
  const viewC = readOf("neg-001", "NEG-001 supplier C entire case view and download, read as C");
  assert.equal(viewB(json({ status: "denied" }, 403)), undefined);
  assert.equal(viewC(json({ status: "denied" }, 403)), '{"status":"denied"}');
  assert.equal(viewC({ status: 500, json: null, text: "error" }), undefined);
});
