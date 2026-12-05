import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

async function campaign(scenarios, run, modes = ["scripted", "model-driven"]) {
  const directory = await mkdtemp(join(tmpdir(), "campaign-notice-"));
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "TESTNOTICE", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios, modes,
        model: fakePersonModel(scenarios), evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "TESTNOTICE", ...path.split("/")), "utf8"));
      await run({ summary, read });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

const observed = (file, evidence) => file.observations.find((item) => item.evidence === evidence);

for (const [id, contractId] of [["notice-001", "NOTICE-001"], ["notice-002", "NOTICE-002"]]) {
  test(`${contractId}: both modes run the journey through the real validator and every check is observed by an identity that did not act`, async () => {
    const scenario = scenarioById(id);
    const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${contractId}.json`, import.meta.url), "utf8"));
    await campaign([scenario], async ({ summary, read }) => {
      for (const mode of ["scripted", "model-driven"]) {
        assert.equal(summary.runs.find((run) => run.scenario_id === id && run.mode === mode).status, "completed");
        const record = await read(`tenders/${id}/${mode}/run-record.json`);
        assert.equal(record.contract_id, contractId);
        const file = await read(`tenders/${id}/${mode}/oracle-observations.json`);
        assert.deepEqual(file.observations.map((item) => [item.surface, item.evidence]).sort(), contract.checks.map((check) => [check.surface, check.evidence]).sort());
        const actors = record.stages.map((stage) => stage.actor.identity);
        for (const item of file.observations) {
          assert.equal(item.available, true, item.evidence);
          assert.equal(item.source.http_status, 200, item.evidence);
          assert.equal(actors.includes(item.source.identity), false, `${item.source.identity} acted in the journey`);
        }
        // The comparison the oracle makes, as a local cross-check.
        for (const check of contract.checks) {
          const value = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence).value;
          if (check.kind === "forbidden") assert.notDeepEqual(value, check.expected, check.id);
          else assert.deepEqual(value, check.expected, check.id);
        }
        // The validations the journey relied on executed the pinned SDK; nothing was a fixture result.
        const audit = (await read(`tenders/${id}/${mode}/observations.json`)).find((item) => item.path.startsWith("/audit/cases/"));
        const validations = JSON.parse(audit.body).notice.events.filter((event) => event.type.startsWith("local-validation-"));
        assert.ok(validations.length >= 2);
        for (const event of validations) assert.equal(event.details.sdk_executed, event.details.context_version !== null, event.type);
        assert.equal(validations.filter((event) => event.details.sdk_executed).every((event) => event.details.sdk.version === "1.16.1"), true);
      }
    });
  });
}

test("NOTICE-001 observations follow what happened: an officer who stops after the failed validation is not observed as passed or published", async () => {
  const original = scenarioById("notice-001");
  const [prepare, validate, correct] = original.stages;
  // The officer validates the untitled draft and then tries to publish it without correcting it.
  const steps = [correct.steps[0], correct.steps.at(-2), correct.steps.at(-1)];
  await campaign([{ ...original, stages: [prepare, validate, { ...correct, steps }] }], async ({ read }) => {
    const file = await read("tenders/notice-001/scripted/oracle-observations.json");
    assert.equal(observed(file, "first-local-validation-result").value, "failed");
    assert.equal(observed(file, "draft-state-after-first-validation").value, "editable");
    assert.equal(observed(file, "final-validation-of-complete-fixture-context").value, "a-required-check-failed");
    assert.deepEqual(observed(file, "notice-validation-approval-publication-event-order").value, ["local-validation-failed"]);
    assert.equal(observed(file, "eligible-supplier-notice-availability").value, "not-available");
    assert.equal(observed(file, "notice-validation-official-assurance-claim").value, false);
  }, ["scripted"]);
});

test("NOTICE-002 observations follow what happened: without any validation or approval attempt nothing is observed about them", async () => {
  const original = scenarioById("notice-002");
  // The officer only creates the case, approves the requirements and saves the draft without a validation context.
  const scenario = { ...original, stages: [{ ...original.stages[0], steps: original.stages[0].steps.slice(0, 5) }] };
  await campaign([scenario], async ({ read }) => {
    const file = await read("tenders/notice-002/scripted/oracle-observations.json");
    for (const evidence of ["validation-result-for-incomplete-context", "unauthorised-approval-attempt-result",
      "unauthorised-attempt-authority-and-publication-outcome"]) {
      assert.equal(observed(file, evidence).available, false, evidence);
      assert.equal("value" in observed(file, evidence), false, evidence);
    }
    assert.equal(observed(file, "publication-event-for-incomplete-context-notice").value, "no-platform-publication");
    assert.equal(observed(file, "supplier-availability-for-both-blocked-notices").value, "neither-notice-platform-published");
  }, ["scripted"]);
});

test("the notice personas and goals give the model-driven actor its task without check names or expected results", () => {
  for (const id of ["notice-001", "notice-002"]) {
    for (const stage of scenarioById(id).stages) {
      assert.doesNotMatch(`${stage.persona} ${stage.goal}`, /NOTICE-00|inconclusive|will fail|should fail|must fail|be rejected|be denied|be blocked|expected|oracle|check id/i, `${id}/${stage.id}`);
    }
  }
});
