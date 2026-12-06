import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { workspaceImage } from "./fixtures/campaign-export.mjs";
import { campaignProgrammeCosts, calculateProgrammeCosts, parseProgrammeCostModel, programmeCostCategories } from "../../src/reporting/programme-costs.ts";
import { loadCampaign } from "../../src/reporting/campaign.ts";

const period = { from: "2026-12-01", to: "2026-12-03" };
const asOf = "2026-12-04T00:00:00Z";
const binding = { provider: "azure-ai-foundry", deployment: "example", modelName: "example-model",
  modelVersion: "1", endpointHost: "example.invalid" };
const rate = { id: "illustrative-rate", source: "test rate parameter", currency: "USD", period, binding,
  inputPerMillion: 2, cachedInputPerMillion: 1, outputPerMillion: 4 };

function modelInput() {
  const amounts = [100, 200, 300, 40, 30, 10];
  return {
    version: 1, period, currency: "USD", environment: "test", costCenter: "synthetic",
    entries: programmeCostCategories.map((category, index) => ({
      id: `example-${category}`, mode: "scripted", category, amount: amounts[index], currency: "USD",
      source: `illustrative ${category} parameter`, recordedAt: "2026-12-04T00:00:00Z", period,
      classification: "parameter", ...(category === "azure"
        ? { tags: { "procurement-environment": "test", "cost-center": "synthetic", owner: "example" } } : {}),
    })),
    rates: [rate],
    coverage: [{ mode: "scripted", completeCategories: [...programmeCostCategories], inferenceInAzure: "excluded",
      cohortComplete: true, cohortSource: "example complete cohort",
      inferenceComplete: true, inferenceSource: "example reconciled inference capture" }],
  };
}
function run(id, agent, inputTokens, outputTokens, cachedInputTokens) {
  return { runId: id, caseReference: "case-A", agent, status: "proposed", model: binding,
    startedAt: "2026-12-02T10:00:00Z", completedAt: "2026-12-02T10:01:00Z",
    usage: { inputTokens, outputTokens, cachedInputTokens } };
}
function units() {
  return [
    { id: "unit-A", caseReference: "case-A", mode: "scripted", workflow: "open", unitType: "procedure",
      createdAt: "2026-12-01T10:00:00Z", telemetryAvailable: true,
      runs: [run("a-1", "requirements", 1000, 100, 200), run("a-2", "evaluation", 500, 50, 0)] },
    { id: "unit-B", caseReference: "case-B", mode: "scripted", workflow: "direct", unitType: "procedure",
      createdAt: "2026-12-02T10:00:00Z", telemetryAvailable: true,
      runs: [{ ...run("b-1", "evaluation", 2000, 200, 1000), caseReference: "case-B" }] },
  ];
}
const nearly = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test("sourced period costs and measured tokens produce case, agent and workflow costs without double-counting", () => {
  const report = calculateProgrammeCosts(units(), parseProgrammeCostModel(modelInput()), asOf);
  assert.equal(report.periodClosed, true);
  assert.equal(report.datasets.scripted.populationComplete, true);
  assert.equal(report.datasets.scripted.categories.azure.entries[0].source, "illustrative azure parameter");
  assert.deepEqual(report.datasets.scripted.categories.azure.entries[0].period, period);
  assert.equal(report.rates[0].source, "test rate parameter");
  const [a, b] = report.units;
  nearly(a.inference.amount, 0.0034);
  nearly(a.inference.byAgent.requirements.amount, 0.0022);
  nearly(a.inference.byAgent.evaluation.amount, 0.0012);
  nearly(b.inference.amount, 0.0038);
  assert.equal(a.inference.observedInputTokens, 1500);
  assert.equal(a.inference.runs[0].caseReference, "case-A");
  assert.equal(a.inference.runs[0].rate.source, "test rate parameter");
  nearly(report.datasets.scripted.workflows.open.costPerProcedure, 340.0034);
  nearly(report.datasets.scripted.workflows.direct.costPerProcedure, 340.0038);
  assert.match(report.units[0].inference.classification, /estimate/);
  assert.match(report.allocationMethod, /equally/);
});

test("missing rates, cache details, retry usage and untagged Azure records remain explicit unknowns", () => {
  const input = modelInput();
  input.entries.find((entry) => entry.category === "azure").tags = {};
  const data = units();
  delete data[0].runs[0].usage.cachedInputTokens;
  data[0].runs[1].usage.unmeasuredRetryAttempts = 1;
  data[1].runs[0].usage = null;
  const report = calculateProgrammeCosts(data, parseProgrammeCostModel(input), asOf);
  assert.deepEqual(report.unallocated.map((entry) => entry.reason), ["missing-tags"]);
  assert.equal(report.datasets.scripted.categories.azure.status, "unknown");
  assert.ok(report.datasets.scripted.categories.azure.incompleteReasons.includes("untagged-azure-records"));
  assert.equal(report.datasets.scripted.workflows.open.costPerProcedure, null);
  assert.equal(report.units[0].inference.amount, null);
  assert.deepEqual(report.units[0].inference.runs.map((r) => r.reason), ["cached-token-count-missing", "retry-usage-missing"]);
  nearly(report.units[0].inference.observedAmount, 0.0012);
  assert.equal(report.units[1].inference.missingUsageRuns, 1);
  assert.equal(report.units[1].inference.observedInputTokens, null);
  assert.equal(report.units[1].inference.runs[0].reason, "usage-missing");
  const unpriced = calculateProgrammeCosts(units(), null, asOf);
  assert.equal(unpriced.units[0].inference.amount, null);
  assert.equal(unpriced.units[0].inference.runs[0].reason, "rate-missing");
  assert.equal(unpriced.datasets.scripted.workflows.open.costPerProcedure, null);
});

test("Azure inference overlap is not added twice and unspecified coverage never means zero", () => {
  const input = modelInput();
  input.coverage[0].inferenceInAzure = "included";
  const report = calculateProgrammeCosts(units(), parseProgrammeCostModel(input), asOf);
  nearly(report.datasets.scripted.workflows.open.costPerProcedure, 340);
  nearly(report.units[0].inference.amount, 0.0034);
  input.coverage[0].inferenceInAzure = "unknown";
  assert.equal(calculateProgrammeCosts(units(), parseProgrammeCostModel(input), asOf).datasets.scripted.workflows.open.costPerProcedure, null);
  input.coverage[0].inferenceInAzure = "excluded";
  input.entries = input.entries.filter((entry) => entry.category !== "licences");
  const missing = calculateProgrammeCosts(units(), parseProgrammeCostModel(input), asOf);
  assert.equal(missing.datasets.scripted.categories.licences.amount, null);
  assert.equal(missing.datasets.scripted.workflows.open.costPerProcedure, null);
});

test("a missing capture reconciliation cannot turn absent inference records into zero cost", () => {
  const input = modelInput();
  input.coverage[0].inferenceComplete = false;
  const data = units();
  data[0].runs = [];
  const report = calculateProgrammeCosts(data, parseProgrammeCostModel(input), asOf);
  assert.equal(report.units[0].inference.captureComplete, false);
  assert.equal(report.units[0].inference.amount, null);
  assert.equal(report.datasets.scripted.workflows.open.costPerProcedure, null);
  input.coverage[0].inferenceInAzure = "included";
  const inclusive = calculateProgrammeCosts(data, parseProgrammeCostModel(input), asOf);
  assert.equal(inclusive.units[0].inference.amount, null);
  nearly(inclusive.datasets.scripted.workflows.open.costPerProcedure, 340);
});

test("cohorts, modes, period closure, excluded images and tagged Azure scopes cannot be mixed", () => {
  const input = modelInput();
  input.entries.push({ ...input.entries.find((entry) => entry.category === "azure"), id: "other-environment",
    amount: 999, tags: { "procurement-environment": "other", "cost-center": "synthetic" } });
  const otherMode = { ...units()[0], id: "model-A", mode: "model-driven", runs: [] };
  const report = calculateProgrammeCosts([...units(), otherMode], parseProgrammeCostModel(input), asOf);
  assert.deepEqual(report.unallocated.map((entry) => entry.reason), ["outside-scope"]);
  nearly(report.datasets.scripted.workflows.open.costPerProcedure, 340.0034);
  assert.equal(report.datasets["model-driven"].workflows.open.costPerProcedure, null);
  assert.equal(calculateProgrammeCosts(units(), parseProgrammeCostModel(input), "2026-12-03T10:00:00Z")
    .datasets.scripted.workflows.open.costPerProcedure, null);
  assert.equal(calculateProgrammeCosts(units(), parseProgrammeCostModel(input), asOf, ["scripted"])
    .datasets.scripted.workflows.open.costPerProcedure, null);
  const previous = { ...units()[0], id: "older-case", createdAt: "2026-11-30T10:00:00Z" };
  const withOlderActivity = calculateProgrammeCosts([...units(), previous], parseProgrammeCostModel(input), asOf);
  assert.equal(withOlderActivity.units[2].inCohort, false);
  assert.equal(withOlderActivity.datasets.scripted.outsideCohortActivity, true);
  assert.equal(withOlderActivity.datasets.scripted.workflows.open.costPerProcedure, null);
});

test("records entered after the report cutoff do not supply coverage for earlier reports", () => {
  const input = modelInput();
  input.entries.push({ ...input.entries[0], id: "later-build", recordedAt: "2026-12-05T00:00:00Z" });
  const report = calculateProgrammeCosts(units(), parseProgrammeCostModel(input), asOf);
  assert.equal(report.datasets.scripted.categories["build-labour"].amount, 100);
  assert.equal(report.datasets.scripted.categories["build-labour"].status, "partial");
  assert.ok(report.datasets.scripted.categories["build-labour"].incompleteReasons.includes("records-after-cutoff"));
  assert.equal(report.datasets.scripted.workflows.open.costPerProcedure, null);
});

test("invalid sources, conflicting currencies, duplicate records and overlapping rates fail visibly", () => {
  for (const change of [
    (input) => { input.entries[0].source = ""; },
    (input) => { input.entries[0].currency = "EUR"; },
    (input) => { input.entries[0].period = { from: "2026-12-01", to: "2026-12-02" }; },
    (input) => { input.entries[1].id = input.entries[0].id; },
    (input) => { input.coverage[0].cohortComplete = "yes"; },
    (input) => { delete input.coverage[0].inferenceComplete; },
    (input) => { input.rates[0].inputPerMillion = -1; },
    (input) => { input.entries[2].tags = { "cost-center": "synthetic", "Cost-Center": "other" }; },
  ]) {
    const input = structuredClone(modelInput());
    change(input);
    assert.throws(() => parseProgrammeCostModel(input));
  }
  const overlapping = structuredClone(modelInput());
  overlapping.rates.push({ ...overlapping.rates[0], id: "another-rate" });
  assert.throws(() => calculateProgrammeCosts(units(), parseProgrammeCostModel(overlapping), asOf), /Overlapping rates/);
  const badUsage = units();
  badUsage[0].runs[0].usage.inputTokens = -1;
  assert.throws(() => calculateProgrammeCosts(badUsage, parseProgrammeCostModel(modelInput()), asOf), /Invalid inference usage/);
  const duplicateRuns = units();
  duplicateRuns[0].runs.push(duplicateRuns[0].runs[0]);
  assert.throws(() => calculateProgrammeCosts(duplicateRuns, parseProgrammeCostModel(modelInput()), asOf), /Run IDs within a unit/);
});

test("campaign report reads case-scoped workspace telemetry and places the cost KPI beside effort", () => {
  const directory = mkdtempSync(join(tmpdir(), "programme-costs-"));
  try {
    const image = workspaceImage(directory, "workspace.sqlite", (workspace) => {
      workspace.needCase("COST-CASE-SYNTHETIC", "2026-12-01T08:00:00Z");
      workspace.caseContext("COST-CASE-SYNTHETIC", "2026-12-01T08:00:00Z",
        { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
      workspace.effort("COST-CASE-SYNTHETIC", "buyer", 1, "measured", "2026-12-01T09:00:00Z");
      workspace.effortComplete("COST-CASE-SYNTHETIC", "buyer", "2026-12-01T09:00:00Z");
      workspace.agentRun("COST-CASE-SYNTHETIC", "run-1", "requirements", "proposed", "2026-12-02T10:00:00Z");
      workspace.sql("UPDATE agent_runs SET model_json = ?, usage_json = ? WHERE run_id = ?", JSON.stringify(binding),
        JSON.stringify({ inputTokens: 1000, outputTokens: 100, cachedInputTokens: 200 }), "run-1");
    });
    const manifest = { campaign: "TEST", synthetic: true, exportedAt: asOf, units: [{
      case: "COST-CASE-SYNTHETIC", workspace: "workspace-1", mode: "scripted", workflow: "wrong-manifest-workflow", unit: "procedure",
      publicationApplicable: false, competitive: false, ...image,
      fixtures: { needCase: "COST-CASE-SYNTHETIC", limitsTender: null, reviewTender: null },
    }] };
    const manifestPath = join(directory, "manifest.json"), inputPath = join(directory, "costs.json"), out = join(directory, "report");
    writeFileSync(manifestPath, JSON.stringify(manifest));
    writeFileSync(inputPath, JSON.stringify(modelInput()));
    const campaign = loadCampaign(manifestPath);
    const report = campaignProgrammeCosts(campaign, manifestPath, parseProgrammeCostModel(modelInput()), asOf);
    nearly(report.units[0].inference.byAgent.requirements.amount, 0.0022);
    nearly(report.datasets.scripted.workflows["open-procedure"].costPerProcedure, 680.0022);
    const script = fileURLToPath(new URL("../../scripts/campaign-report.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, `--manifest=${manifestPath}`, `--cost-model=${inputPath}`, `--out=${out}`],
      { encoding: "utf8", timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr);
    const saved = JSON.parse(readFileSync(join(out, "programme-costs.json"), "utf8"));
    nearly(saved.units[0].inference.amount, 0.0022);
    const summary = readFileSync(join(out, "summary.md"), "utf8");
    assert.match(summary, /Buyer hours.*Cost per procedure or call-off/);
    assert.match(summary, /680\.0022 USD/);
    assert.match(summary, /COST-CASE-SYNTHETIC.*requirements.*0\.0022 USD/);

    const withoutModel = join(directory, "report-without-model");
    const baseline = spawnSync(process.execPath, [script, `--manifest=${manifestPath}`, `--out=${withoutModel}`],
      { encoding: "utf8", timeout: 60_000 });
    assert.equal(baseline.status, 0, baseline.stderr);
    const unpriced = JSON.parse(readFileSync(join(withoutModel, "programme-costs.json"), "utf8"));
    assert.equal(unpriced.units[0].inference.amount, null);
    assert.equal(unpriced.datasets.scripted.workflows["open-procedure"].costPerProcedure, null);
    assert.match(readFileSync(join(withoutModel, "summary.md"), "utf8"), /Cost per procedure or call-off/);

    const duplicate = { ...manifest.units[0], workspace: "workspace-2" };
    writeFileSync(manifestPath, JSON.stringify({ ...manifest, units: [manifest.units[0], duplicate] }));
    const reused = campaignProgrammeCosts(loadCampaign(manifestPath), manifestPath, parseProgrammeCostModel(modelInput()), asOf);
    assert.equal(reused.datasets.scripted.populationComplete, false);
    assert.ok(reused.datasets.scripted.populationIncompleteReasons.includes("campaign-unverified-or-excluded"));
    assert.equal(reused.datasets.scripted.workflows["open-procedure"].costPerProcedure, null);
    assert.ok(reused.limitations.some((item) => item.includes("reused")));

    writeFileSync(join(directory, "workspace.sqlite"), "changed");
    assert.throws(() => campaignProgrammeCosts(campaign, manifestPath, parseProgrammeCostModel(modelInput()), asOf),
      /changed after verification/);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test("recovered model calls are priced against their case and never double-count a recorded run", () => {
  const directory = mkdtempSync(join(tmpdir(), "programme-costs-"));
  try {
    const usage = JSON.stringify({ inputTokens: 1000, outputTokens: 100, cachedInputTokens: 200 });
    const call = (workspace, callId, runId, recoveredAt, reason) => workspace.sql(`INSERT INTO inference_calls (call_id, run_id,
      case_reference, agent_id, agent_version, model_json, served_model, outcome, usage_json, started_at, completed_at, recovered_at,
      recovery_reason) VALUES (?, ?, 'COST-CASE-SYNTHETIC', 'requirements', 'v1', ?, NULL, 'answered', ?, '2026-12-02T11:00:00Z',
      '2026-12-02T11:00:01Z', ?, ?)`, callId, runId, JSON.stringify(binding), usage, recoveredAt, reason);
    const image = workspaceImage(directory, "workspace.sqlite", (workspace) => {
      workspace.needCase("COST-CASE-SYNTHETIC", "2026-12-01T08:00:00Z");
      workspace.caseContext("COST-CASE-SYNTHETIC", "2026-12-01T08:00:00Z",
        { procedure: "open-procedure", buyerType: "local-authority", competitive: true });
      workspace.agentRun("COST-CASE-SYNTHETIC", "legacy-run", "requirements", "proposed", "2026-12-02T10:00:00Z");
      workspace.sql("UPDATE agent_runs SET model_json = ?, usage_json = ? WHERE run_id = ?", JSON.stringify(binding), usage, "legacy-run");
      workspace.agentRun("COST-CASE-SYNTHETIC", "recorded-run", "requirements", "proposed", "2026-12-02T11:00:00Z");
      call(workspace, "call-recorded", "recorded-run", null, null);
      call(workspace, "call-discarded", "discarded-run", "2026-12-02T11:00:05Z", "operation-failed");
      workspace.sql(`INSERT INTO inference_calls (call_id, run_id, case_reference, agent_id, agent_version, model_json, outcome,
        started_at, recovered_at, recovery_reason) VALUES ('call-interrupted', 'interrupted-run', 'COST-CASE-SYNTHETIC', 'requirements',
        'v1', ?, 'interrupted', '2026-12-02T12:00:00Z', '2026-12-02T12:20:00Z', 'process-interrupted')`, JSON.stringify(binding));
    });
    const manifestPath = join(directory, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify({ campaign: "TEST", synthetic: true, exportedAt: asOf, units: [{
      case: "COST-CASE-SYNTHETIC", workspace: "workspace-1", mode: "scripted", workflow: "open-procedure", unit: "procedure",
      publicationApplicable: false, competitive: false, ...image,
      fixtures: { needCase: "COST-CASE-SYNTHETIC", limitsTender: null, reviewTender: null },
    }] }));
    const inference = campaignProgrammeCosts(loadCampaign(manifestPath), manifestPath, parseProgrammeCostModel(modelInput()), asOf)
      .units[0].inference;
    assert.equal(inference.attemptedRuns, 4, "the recorded run is counted once, through its call");
    assert.equal(inference.ledgerCalls, 3);
    assert.equal(inference.recoveredCalls, 2);
    assert.equal(inference.interruptedCalls, 1);
    assert.equal(inference.runsWithoutCallRecord, 1);
    const discarded = inference.runs.find((run) => run.callId === "call-discarded");
    assert.equal(discarded.status, "discarded");
    assert.equal(discarded.recovered, true);
    assert.equal(discarded.caseReference, "COST-CASE-SYNTHETIC");
    nearly(discarded.amount, 0.0022);
    const interrupted = inference.runs.find((run) => run.callId === "call-interrupted");
    assert.deepEqual([interrupted.interrupted, interrupted.caseReference, interrupted.amount, interrupted.reason],
      [true, "COST-CASE-SYNTHETIC", null, "usage-missing"], "a call whose usage is unknown is attributed but never priced as zero");
    assert.equal(inference.amount, null);
    nearly(inference.observedAmount, 0.0066);
    assert.equal(inference.byAgent.requirements.amount, null);
    nearly(inference.byAgent.requirements.observedAmount, 0.0066);
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
