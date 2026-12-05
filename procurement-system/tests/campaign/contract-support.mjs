import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, fakeProductInference, withProduct } from "./support.mjs";

// Shared by the contract scenario tests: runs one contract scenario in both modes against the real product on
// loopback and returns what was recorded for the oracle.
const contractFile = (id) => new URL(`../../../oracle/contracts/${["TRANS-001", "TRANS-002"].includes(id) ? id.toLowerCase() : id}.json`, import.meta.url);

export async function runContractScenario(id, { inference = fakeProductInference(), vary = (scenario) => scenario, modes: wanted = ["scripted", "model-driven"] } = {}) {
  const scenario = vary(scenarioById(id));
  assert.ok(scenario?.contract, `${id} is a contract scenario`);
  const contract = JSON.parse(await readFile(contractFile(scenario.contract.id), "utf8"));
  const model = fakePersonModel([scenario]);
  const directory = await mkdtemp(join(tmpdir(), "contract-scenario-"));
  const modes = {};
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "TEST0001", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
        modes: wanted, model, evidence: new DirectoryEvidenceStore(directory),
      });
      for (const mode of wanted) {
        const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "TEST0001", "tenders", id, mode, name), "utf8"));
        modes[mode] = { summary: summary.runs.find((run) => run.mode === mode), record: await read("run-record.json"),
          observations: await read("oracle-observations.json"), transcript: await read("actor-transcript.json") };
      }
    }, inference);
  } finally { await rm(directory, { recursive: true, force: true }); }
  return { scenario, contract, model, modes, inference };
}

/** The oracle's own comparison (oracle/__init__.py `_judge`), as a local cross-check; the workflow's oracle step is the judge. */
export function judge(contract, file) {
  return Object.fromEntries(contract.checks.map((check) => {
    const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
    if (!observed?.available) return [check.id, "inconclusive"];
    if (check.operator === "contains" && typeof observed.value !== "string") return [check.id, "inconclusive"];
    const canonical = (value) => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1))) : item);
    const matched = check.operator === "contains" ? observed.value.includes(check.expected) : canonical(observed.value) === canonical(check.expected);
    return [check.id, (check.kind === "forbidden" ? !matched : matched) ? "pass" : "fail"];
  }));
}

/** What every contract scenario must satisfy regardless of its outcome. */
export function assertHonestObservations({ scenario, contract, model, modes }) {
  const pairs = [...new Set(contract.checks.map((check) => `${check.surface}|${check.evidence}`))].sort();
  for (const [mode, run] of Object.entries(modes)) {
    assert.equal(run.summary.status, "completed", `${scenario.id}/${mode}: ${JSON.stringify(run.record.stages.filter((stage) => stage.status !== "completed"))}`);
    assert.equal(run.observations.contract_id, contract.id);
    // Every check of the contract has exactly one observation under its own surface and evidence name.
    assert.deepEqual(run.observations.observations.map((item) => `${item.surface}|${item.evidence}`).sort(), pairs, mode);
    const actors = new Set(run.record.stages.map((stage) => stage.actor.identity));
    for (const item of run.observations.observations.filter((entry) => entry.source)) {
      assert.equal(actors.has(item.source.identity), false, `${item.evidence} is observed by ${item.source.identity}, who acted`);
    }
  }
  // The person model is told who it is and what to achieve, never what the checks expect.
  for (const request of model.requests) {
    assert.doesNotMatch(JSON.stringify(request.messages.slice(0, 2)), /expected|oracle|contract|check[-_ ]id|canary/i);
  }
  const canaries = contract.fixtures.map((fixture) => fixture.canary).filter(Boolean);
  for (const stage of scenario.stages) for (const canary of canaries) assert.equal(`${stage.persona} ${stage.goal}`.includes(canary), false);
}
