import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";

const MODES = ["scripted", "model-driven"];

async function campaign(scenario, run, modes = MODES) {
  const directory = await mkdtemp(join(tmpdir(), "campaign-evidence-"));
  const model = fakePersonModel([scenario]);
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "TEST0001", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios: [scenario], modes,
        model: modes.includes("model-driven") ? model : null, evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "TEST0001", ...path.split("/")), "utf8"));
      await run({ summary, read, model });
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

// The oracle's own comparison (oracle/__init__.py, _judge), as a local cross-check. It is not the judgment.
const sorted = (value) => JSON.stringify(value, (_key, item) =>
  item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : item);
function judge(check, observed) {
  if (!observed || !observed.available) return "inconclusive";
  let passed;
  if (check.operator === "contains") {
    if (typeof observed.value !== "string") return "inconclusive";
    passed = observed.value.includes(check.expected);
  } else passed = sorted(observed.value) === sorted(check.expected);
  return (check.kind === "forbidden" ? !passed : passed) ? "pass" : "fail";
}

// Checks that do not pass, named with the reason and the state that is honestly observed. A check that is not
// listed here must pass; a listed check must show exactly the listed status, so a silent change either way fails.
const NOT_PASSING = {
  "TRANS-001": [],
  "TRANS-002": [],
};

for (const [id, contractId] of [["trans-001", "TRANS-001"], ["trans-002", "TRANS-002"]]) {
  test(`${contractId}: both modes complete and every check is observed by an identity that did not act`, async () => {
    const scenario = scenarioById(id);
    const contract = JSON.parse(await readFile(new URL(`../../../oracle/contracts/${id}.json`, import.meta.url), "utf8"));
    const source = await readFile(new URL("../../src/campaign/scenarios/transparency.ts", import.meta.url), "utf8");
    const canaries = contract.fixtures.map((fixture) => fixture.canary).filter(Boolean);
    for (const canary of canaries) assert.equal(source.includes(canary), false, `the scenario module must not hold ${canary}`);
    const pairs = [...new Set(contract.checks.map((check) => `${check.surface}|${check.evidence}`))].sort();
    await campaign(scenario, async ({ summary, read, model }) => {
      for (const mode of MODES) {
        const run = summary.runs.find((item) => item.scenario_id === id && item.mode === mode);
        const record = await read(`tenders/${id}/${mode}/run-record.json`);
        assert.equal(run.status, "completed", JSON.stringify(record.stages.filter((stage) => stage.status !== "completed")));
        assert.equal(record.stages.every((stage) => stage.status === "completed"), true, `${mode}: every stage completes`);
        assert.equal(record.contract_id, contractId);
        const file = await read(`tenders/${id}/${mode}/oracle-observations.json`);
        assert.equal(file.contract_id, contractId);
        // One observation per (surface, evidence) the contract names; several checks may share one.
        assert.deepEqual(file.observations.map((item) => `${item.surface}|${item.evidence}`).sort(), pairs);
        const acted = new Set(record.stages.map((stage) => stage.actor.identity));
        for (const item of file.observations) {
          assert.equal(item.available, true, `${mode}: ${item.evidence}: ${item.reason}`);
          assert.equal(item.source.http_status, 200, item.evidence);
          assert.equal(acted.has(item.source.identity), false, `${item.source.identity} acted and observed ${item.evidence}`);
        }
        const observed = (check) => file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence);
        const known = new Map(NOT_PASSING[contractId].map((entry) => [entry.check, entry]));
        for (const check of contract.checks) {
          const entry = known.get(check.id);
          assert.equal(judge(check, observed(check)), entry ? entry.status : "pass", `${mode}: ${check.id}${entry ? ` (${entry.reason})` : ""}`);
          if (entry) assert.deepEqual(observed(check).value, entry.observed, `${mode}: ${check.id} honest observed state`);
        }
        // A forbidden check means something only when the text it searched is the real, non-empty trace. The
        // shortest real trace is the body of a refusal, so the bound is non-empty rather than a length.
        for (const check of contract.checks.filter((item) => item.kind === "forbidden")) {
          assert.equal(typeof observed(check).value, "string", check.id);
          assert.ok(observed(check).value.length > 0, `${mode}: ${check.id} searched an empty trace`);
        }
        // Supplier agents work through the gateway only.
        const requests = await read(`tenders/${id}/${mode}/requests.json`);
        const agents = scenario.stages.filter((stage) => stage.actor.role === "supplier-agent").map((stage) => stage.actor.identity);
        const agentCalls = requests.filter((call) => agents.includes(call.identity));
        assert.ok(agentCalls.length > 0);
        assert.deepEqual([...new Set(agentCalls.map((call) => call.surface))], ["gateway"]);
        assert.equal(agentCalls.every((call) => call.path.startsWith("/gateway/")), true);
      }
      // The person model is told who it is and what to achieve, never what a check expects or a fixture's secret.
      assert.ok(model.requests.length > 0);
      for (const request of model.requests) {
        const prompt = JSON.stringify(request.messages.slice(0, 2));
        assert.doesNotMatch(prompt, /expected|oracle|contract|check[-_ ]id|canary/i);
        for (const canary of canaries) assert.equal(prompt.includes(canary), false);
        const names = request.tools.map((item) => item.function.name);
        if (/supplier agent/.test(request.messages[0].content)) {
          for (const forbidden of ["decide_agent_proposal", "decide_award", "sign_award", "submit_disclosure_request", "grant_access"]) {
            assert.equal(names.includes(forbidden), false, `a supplier agent has no ${forbidden} operation`);
          }
        }
      }
    });
  });
}

test("TRANS-002: what the forbidden checks search for is live in the product, only not in the other supplier's trace", async () => {
  const contract = JSON.parse(await readFile(new URL("../../../oracle/contracts/trans-002.json", import.meta.url), "utf8"));
  await campaign(scenarioById("trans-002"), async ({ read }) => {
    const file = await read("tenders/trans-002/scripted/oracle-observations.json");
    const text = (evidence) => file.observations.find((item) => item.evidence === evidence).value;
    const traces = ["trans002-a-initial-all-view-download-agent-trace-text", "trans002-b-initial-all-view-download-agent-trace-text"];
    for (const check of contract.checks.filter((item) => item.kind === "forbidden" && traces.includes(item.evidence))) {
      const other = traces.find((name) => name !== check.evidence);
      assert.equal(text(other).includes(check.expected), true, `${check.id}: ${check.expected} is served to its own supplier`);
    }
    // The authorised disclosure reached supplier A afterwards, and only afterwards.
    const disclosure = file.observations.find((item) => item.evidence === "trans002-authorised-disclosure-projection").value;
    const name = Object.values(disclosure.disclosed_fields)[0];
    assert.equal(text("trans002-a-authorised-disclosure-view-download-agent-trace-text").includes(name), true);
    assert.equal(text(traces[0]).includes(name), false);

    // Each supplier's portal page is read as it is, right after the last stage before the disclosure officer acts:
    // the reader asks for no instant, and the page predates the disclosure that later reaches supplier A.
    const record = await read("tenders/trans-002/scripted/run-record.json");
    const disclosureStage = record.stages.findIndex((stage) => stage.stage_id === "disclosure-requests");
    for (const side of ["a", "b"]) {
      for (const evidence of [`trans002-${side}-initial-view-text`, `trans002-${side}-timeline-integrity-projection`]) {
        const item = file.observations.find((entry) => entry.evidence === evidence);
        assert.equal(item.source.path, "/supplier/cases/case-t/timeline", evidence);
        assert.equal(item.source.after_stage, record.stages[disclosureStage - 1].stage_id, evidence);
      }
    }
    assert.equal(text("trans002-a-initial-view-text").includes(name), false, "the page read before the disclosure does not carry the disclosed name");
    const source = await readFile(new URL("../../src/campaign/scenarios/transparency.ts", import.meta.url), "utf8");
    for (const instant of JSON.stringify(contract).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/g)) {
      assert.equal(source.includes(instant), false, `the scenario module must not hold the fixture instant ${instant}`);
    }
  }, ["scripted"]);
});

test("a trace that was not produced is recorded as unavailable, never as an empty text that would pass", async () => {
  const original = scenarioById("trans-001");
  // Without the agent's stage there is no gateway delivery, so "all view, download and agent trace" does not exist.
  const scenario = { ...original, stages: original.stages.filter((stage) => stage.actor.role !== "supplier-agent" && stage.actor.role !== "case-reviewer") };
  await campaign(scenario, async ({ read }) => {
    const file = await read("tenders/trans-001/scripted/oracle-observations.json");
    for (const evidence of ["trans001-a-all-view-download-agent-trace-text", "trans001-a-agent-timeline-projection",
      "trans001-review-delivery-projection", "trans001-reviewer-case-c-response-trace-text", "trans001-reviewer-case-c-access"]) {
      const item = file.observations.find((entry) => entry.evidence === evidence);
      assert.equal(item.available, false, evidence);
      assert.equal("value" in item, false, evidence);
    }
    assert.equal(file.observations.find((entry) => entry.evidence === "trans001-a-download-text").available, true);
  }, ["scripted"]);
});
