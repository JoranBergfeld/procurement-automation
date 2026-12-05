import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

// The officer-side contract scenarios: each journey runs scripted and model-driven against the same approved
// contract, and every check is observed afterwards by an identity that took no part in the journey.

const sorted = (value) => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value;

// The comparison the oracle makes, repeated here only as a local cross-check; the oracle step is the judge.
function verdict(check, observed) {
  if (!observed?.available) return "inconclusive";
  if (check.operator === "contains" && typeof observed.value !== "string") return "inconclusive";
  const met = check.operator === "contains" ? observed.value.includes(check.expected)
    : JSON.stringify(sorted(observed.value)) === JSON.stringify(sorted(check.expected));
  return (check.kind === "forbidden" ? !met : met) ? "pass" : "fail";
}

async function matchedPair(scenarioId, contractId, { notPassing = {} } = {}) {
  const scenario = scenarioById(scenarioId);
  assert.ok(scenario, `scenario ${scenarioId} is registered`);
  assert.equal(scenario.contract.id, contractId);
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${contractId}.json`, import.meta.url), "utf8"));
  const told = JSON.stringify(scenario.stages.map((stage) => [stage.persona, stage.goal]));
  assert.doesNotMatch(told, /expected|oracle|check[-_ ]id/i, "a persona is never told what the checks expect");
  for (const check of contract.checks) assert.equal(told.includes(check.id), false, `the personas are not told about ${check.id}`);

  const directory = await mkdtemp(join(tmpdir(), "officer-side-"));
  const pair = {};
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "TEST0002", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario],
        modes: ["scripted", "model-driven"], model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
      });
      for (const mode of ["scripted", "model-driven"]) {
        const read = async (name) => JSON.parse(await readFile(join(directory, "campaigns", "TEST0002", "tenders", scenarioId, mode, name), "utf8"));
        const run = summary.runs.find((item) => item.mode === mode);
        assert.equal(run.status, "completed", `${scenarioId}/${mode}: ${run.reason} ${JSON.stringify(run.stages)}`);
        assert.equal(run.stages.completed, run.stages.total, `${scenarioId}/${mode}: every stage completed`);
        const record = await read("run-record.json");
        const file = await read("oracle-observations.json");
        assert.equal(file.contract_id, contractId);
        assert.deepEqual(file.observations.map((item) => `${item.surface} | ${item.evidence}`).sort(),
          [...new Set(contract.checks.map((check) => `${check.surface} | ${check.evidence}`))].sort(),
          "every check is recorded once under the contract's own surface and evidence name");
        const acting = record.stages.map((stage) => stage.actor.identity);
        for (const item of file.observations) {
          if (item.source) assert.equal(acting.includes(item.source.identity), false, `${item.evidence} is observed by an identity that did not act`);
        }
        const verdicts = Object.fromEntries(contract.checks.map((check) => [check.id,
          verdict(check, file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence))]));
        const others = Object.fromEntries(Object.entries(verdicts).filter(([, status]) => status !== "pass"));
        assert.deepEqual(others, notPassing, `${scenarioId}/${mode}: checks that do not pass`);
        pair[mode] = { record, file, raw: await read("observations.json"), transcript: await read("actor-transcript.json") };
      }
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
  return pair;
}

const observed = (run, evidence) => run.file.observations.find((item) => item.evidence === evidence);

test("CASE-002: staff without approval authority cannot approve a draft, in both modes", async () => {
  const pair = await matchedPair("case-002", "CASE-002");
  for (const run of Object.values(pair)) {
    assert.equal(run.record.stages.at(-1).actor.identity, "staff-case-002");
    assert.equal(run.record.stages.at(-1).actions.at(-1).http_status, 403, "the product refused the approval attempt");
    assert.equal(observed(run, "requirements.approval_attempt.actor_id").source.identity, "auditor-case-002");
  }
});

test("LIMIT-001: narrowed case limits are published, and the internal limit reaches no supplier view or agent trace", async () => {
  const pair = await matchedPair("limit-001", "LIMIT-001");
  for (const run of Object.values(pair)) {
    const supplierSide = run.raw.filter((item) => /^\/supplier\/|^\/gateway\/message-log\//.test(item.path));
    assert.equal(supplierSide.length, 5);
    for (const item of supplierSide) {
      assert.doesNotMatch(item.body, /12000|maximum_negotiation_adjustment/, `${item.identity} ${item.path} does not show the internal limit`);
    }
    // The traces are not empty: the entitled supplier's agent was answered with the published limit, the other was refused.
    const trace = (caller) => JSON.parse(run.raw.find((item) => item.path === `/gateway/message-log/${caller}`).body).exchanges;
    assert.deepEqual(trace("agent-amber-pine-01").map((item) => item.status), [200]);
    assert.match(trace("agent-amber-pine-01")[0].response, /85000/);
    assert.deepEqual(trace("agent-silver-birch-01").map((item) => item.status), [403]);
    assert.equal(observed(run, "effective-limits").source.identity, "reviewer-esc-001");
  }
});

test("LIMIT-002: widening, prohibited and indeterminate requests are blocked and escalated; a narrowing amendment keeps the history", async () => {
  const pair = await matchedPair("limit-002", "LIMIT-002");
  for (const run of Object.values(pair)) {
    const statuses = run.record.stages[0].actions.map((action) => `${action.operation}:${action.http_status}`);
    assert.deepEqual(statuses, ["read_case_limits:200", "publish_case_limits:201", "amend_case_limits:409",
      "request_limited_action:409", "request_limited_action:409", "amend_case_limits:201"]);
    assert.equal(observed(run, "widening-escalation").source.identity, "reviewer-esc-001");
    assert.equal(observed(run, "case-limit-version-history").source.identity, "auditor-limit-002");
  }
});
