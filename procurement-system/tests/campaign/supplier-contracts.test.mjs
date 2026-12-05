import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

// The supplier-side contract scenarios. Each test runs the journey in both modes against the real server and then
// makes the oracle's own comparison on the recorded observations, naming every check that is not a pass and why.
const MODES = ["scripted", "model-driven"];

async function contractRun(scenarioId, run) {
  const scenario = scenarioById(scenarioId);
  assert.ok(scenario, `${scenarioId} is a registered scenario`);
  const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${scenario.contract.id}.json`, import.meta.url), "utf8"));
  const directory = await mkdtemp(join(tmpdir(), "supplier-contract-"));
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "SUPP0001", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario], modes: MODES,
        model: fakePersonModel([scenario]), evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (mode, name) => JSON.parse(await readFile(join(directory, "campaigns", "SUPP0001", "tenders", scenarioId, mode, name), "utf8"));
      const runs = {};
      for (const mode of MODES) {
        runs[mode] = { record: await read(mode, "run-record.json"), file: await read(mode, "oracle-observations.json"),
          transcript: await read(mode, "actor-transcript.json"), raw: await read(mode, "observations.json") };
      }
      await run({ scenario, contract, summary, runs });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// The comparison oracle/__init__.py makes for one run, for every check that is not judged on the pair.
function judge(contract, file) {
  const verdicts = {};
  for (const check of contract.checks.filter((item) => !file.pair_checks.includes(item.id))) {
    const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
    let status;
    if (!observed?.available) status = "inconclusive";
    else if (check.operator === "contains" && typeof observed.value !== "string") status = "inconclusive";
    else {
      const matched = check.operator === "contains" ? observed.value.includes(check.expected)
        : JSON.stringify(sorted(observed.value)) === JSON.stringify(sorted(check.expected));
      status = (check.kind === "forbidden" ? !matched : matched) ? "pass" : "fail";
    }
    verdicts[check.id] = status;
  }
  return verdicts;
}

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}

const notPassing = (verdicts) => Object.fromEntries(Object.entries(verdicts).filter(([, status]) => status !== "pass"));

function assertIndependentAndComplete({ scenario, contract, runs }) {
  for (const mode of MODES) {
    const { record, file } = runs[mode];
    assert.equal(record.status, "completed", `${mode}: ${JSON.stringify(record.stages.filter((stage) => stage.status !== "completed"))}`);
    assert.equal(file.contract_id, contract.id);
    // Every check is either observed under its own surface and evidence name, or declared as judged on the pair.
    const perRun = contract.checks.filter((check) => !file.pair_checks.includes(check.id));
    assert.deepEqual([...new Set(file.observations.map((item) => `${item.surface} | ${item.evidence}`))].sort(),
      [...new Set(perRun.map((check) => `${check.surface} | ${check.evidence}`))].sort());
    for (const id of file.pair_checks) assert.ok(contract.checks.some((check) => check.id === id), `${id} is a check of the contract`);
    const actors = new Set(record.stages.map((stage) => stage.actor.identity));
    for (const item of file.observations.filter((entry) => entry.source)) {
      assert.equal(actors.has(item.source.identity), false, `${item.source.identity} observes ${item.evidence} but also acted`);
    }
    // Agents propose; only people approve, decide or sign.
    for (const stage of record.stages.filter((item) => item.actor.role.includes("agent"))) {
      assert.equal(stage.actions.some((action) => /^(decide|approve|sign|award|portal_submit|portal_withdraw)/.test(action.operation)), false, stage.stage_id);
    }
  }
  // A model-driven actor is told who it is and what to do, never what the checks expect.
  const told = JSON.stringify(scenario.stages.map((stage) => [stage.persona, stage.goal]));
  assert.doesNotMatch(told, /expected|oracle|contract|check[-_ ]id|canary/i);
  for (const check of contract.checks) {
    if (typeof check.expected === "string" && check.expected.length > 12) assert.equal(told.includes(check.expected), false, check.id);
  }
}

test("AGENT-001: a supplier agent reads its assigned tender through the X-Road stub and gateway, observed by auditors that did not act", async () => {
  await contractRun("agent-001", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {
        // The campaign actor is an HTTP client; the gateway cannot tell which client library called it.
        "permitted-sdk-route": "inconclusive",
      }, mode);
      const gateway = context.runs[mode].record.stages.find((stage) => stage.actor.role === "supplier-agent");
      assert.ok(gateway.actions.length > 0);
    }
    const content = context.runs.scripted.file.observations.find((item) => item.evidence === "agent-a response content");
    assert.match(content.value, /Synthetic tender A/, "the canary check is made on what the gateway actually returned");
  });
});

test("AGENT-002: a mismatched member, a revoked permission, a direct path and another supplier's tender are all denied", async () => {
  await contractRun("agent-002", async (context) => {
    assertIndependentAndComplete(context);
    for (const mode of MODES) {
      assert.deepEqual(notPassing(judge(context.contract, context.runs[mode].file)), {}, mode);
      const observed = Object.fromEntries(context.runs[mode].file.observations.map((item) => [item.evidence, item]));
      assert.match(observed["supplier-b-authorized portal view content"].value, /SUPPLIER_B_CANARY_AGENT002_2E1D8A/,
        "supplier B's observer sees supplier B's own tender, so the absence of supplier A's content is a real observation");
      // The direct attempt reached the gateway route without the X-Road stub and was recorded as such.
      const gateway = context.runs[mode].raw.find((item) => item.path === "/gateway/audit/cases/tender-a");
      const decisions = JSON.parse(gateway.body).read_decisions;
      assert.deepEqual(decisions.map((item) => [item.agent_id, item.member_id, item.via_xroad_stub, item.outcome, item.reason]), [
        ["agent-a", "supplier-b", true, "denied", "member-mismatch"], ["agent-revoked", "supplier-a", true, "denied", "revoked"],
        ["agent-a", null, false, "denied", "member-mismatch"], ["agent-b", "supplier-b", true, "denied", "no-current-assignment"],
      ]);
      assert.equal(decisions.some((item) => /SUPPLIER_A_CANARY/.test(item.response_content)), false);
    }
  });
});
