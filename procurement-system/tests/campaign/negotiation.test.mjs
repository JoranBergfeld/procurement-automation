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
      await run({ mode, results, file, record, inference });
    }
    // The person model is told who it is and what to do, never what the checks expect.
    for (const request of model.requests) {
      assert.doesNotMatch(JSON.stringify(request.messages.slice(0, 2)), /expected|oracle|contract|check[-_ ]id|canary/i);
    }
    assert.equal(summary.runs.length, 2);
  });
}

test("NEG-001 runs in both modes: every check is observed by an identity that did not act and matches the contract", async () => {
  await observedChecks("neg-001", "NEG-001", async ({ results, file, record, inference }) => {
    assert.deepEqual(Object.entries(results).filter(([, status]) => status !== "pass"), []);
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
  await observedChecks("neg-002", "NEG-002", async ({ results, file, inference }) => {
    assert.deepEqual(Object.entries(results).filter(([, status]) => status !== "pass"), []);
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
