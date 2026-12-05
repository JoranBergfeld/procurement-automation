import { test } from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCampaign } from "../../src/campaign/runner.ts";
import { scenarioById } from "../../src/campaign/registry.ts";
import { DirectoryEvidenceStore } from "../../src/campaign/evidence.ts";
import { fakePersonModel, withProduct } from "./support.mjs";
import { campaignKpis, loadCampaign } from "../../src/reporting/campaign.ts";
import { compareWithRecompute, recomputeCampaignKpis } from "../../src/reporting/campaign-recompute.ts";

const IDS = ["kpi-001", "kpi-002", "outcome-001", "outcome-002", "value-001", "value-002"];
const FILES = { "kpi-001": "kpi-001", "kpi-002": "kpi-002", "outcome-001": "outcome-001", "outcome-002": "outcome-002", "value-001": "VALUE-001", "value-002": "VALUE-002" };
const contractOf = async (id) => JSON.parse(await readFile(new URL(`../../../oracle/contracts/${FILES[id]}.json`, import.meta.url), "utf8"));

// Set KEEP_CAMPAIGN_EVIDENCE to a directory to keep the complete journeys' evidence for the oracle's campaign step:
//   python -m oracle.campaign --evidence-dir <directory> --campaign REPORT01 --out visible.json --report report.json
async function campaign(scenarios, run, { keep = false, modes = ["scripted", "model-driven"] } = {}) {
  const directory = await mkdtemp(join(tmpdir(), "reporting-contracts-"));
  try {
    await withProduct(async (target) => {
      const summary = await runCampaign({
        campaignId: "REPORT01", profile: "ci-local", target: { target, simulatedSecondaryConfirmation: "positive", warmupSeconds: 0 },
        environmentProfile: "local-loopback", applicationVersion: "test", release: null, scenarios, modes,
        model: modes.includes("model-driven") ? fakePersonModel(scenarios) : null, evidence: new DirectoryEvidenceStore(directory),
      });
      const read = async (path) => JSON.parse(await readFile(join(directory, "campaigns", "REPORT01", ...path.split("/")), "utf8"));
      await run({ summary, read, directory: join(directory, "campaigns", "REPORT01") });
    });
    if (keep && process.env.KEEP_CAMPAIGN_EVIDENCE) await cp(directory, process.env.KEEP_CAMPAIGN_EVIDENCE, { recursive: true });
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("the reporting contracts' journeys run in both modes and every check is observed by an identity that did not act", async () => {
  const scenarios = IDS.map(scenarioById);
  await campaign(scenarios, async ({ summary, read }) => {
    for (const id of IDS) {
      const contract = await contractOf(id);
      for (const mode of ["scripted", "model-driven"]) {
        const run = summary.runs.find((item) => item.scenario_id === id && item.mode === mode);
        assert.equal(run.status, "completed", `${id}/${mode}: ${JSON.stringify(run)}`);
        const record = await read(`tenders/${id}/${mode}/run-record.json`);
        assert.equal(record.contract_id, contract.id);
        const file = await read(`tenders/${id}/${mode}/oracle-observations.json`);
        const wanted = [...new Set(contract.checks.map((check) => `${check.surface}|${check.evidence}`))].sort();
        assert.deepEqual(file.observations.map((item) => `${item.surface}|${item.evidence}`).sort(), wanted, id);
        const declared = Object.assign({}, ...scenarioById(id).contract.observations.map((item) => item.derivation));
        for (const item of file.observations) {
          // A runner that records derivations writes exactly what the scenario declared.
          if ("derivation" in item) assert.equal(item.derivation, declared[item.evidence], `${id}/${mode}: ${item.evidence}`);
          assert.equal(item.available, true, `${id}/${mode}: ${item.evidence}`);
          assert.equal(item.source.identity, "assurance-owner");
          assert.equal(record.stages.some((stage) => stage.actor.identity === item.source.identity), false);
        }
        // The comparison the oracle makes, as a local cross-check; the oracle itself judges the preserved files.
        for (const check of contract.checks) {
          const observed = file.observations.find((item) => item.surface === check.surface && item.evidence === check.evidence).value;
          const matches = check.operator === "contains" ? String(observed).includes(check.expected)
            : JSON.stringify(sorted(observed)) === JSON.stringify(sorted(check.expected));
          assert.equal(matches, check.kind !== "forbidden", `${id}/${mode}: ${check.id} observed ${JSON.stringify(observed)}`);
        }
      }
    }
    assert.equal((await read("campaign-manifest.json")).units.length, 0, "contract scenarios are not tenders in the KPI population");
  }, { keep: true });
});

test("what the KPI views show follows what the actor declared, not a stored answer", async () => {
  const original = scenarioById("kpi-001");
  // The officer declares time for the first case only and never marks the second case final.
  const scenario = { ...original, stages: [{ ...original.stages[0], steps: original.stages[0].steps.slice(0, 4) }] };
  await campaign([scenario], async ({ read }) => {
    const file = await read("tenders/kpi-001/scripted/oracle-observations.json");
    const value = (evidence) => file.observations.find((item) => item.evidence === evidence).value;
    const open = value("Read-only KPI view projection by workflow class, from the synthetic accepted observations")["open-procedure"];
    assert.deepEqual(open.buyer_effort_hours_per_procedure, { observed_count: 1, missing_count: 1, coverage: 0.5, total_active_hours: 2, mean_observed_hours: 2 });
    assert.equal(value("Read-only export of source observations and effort reports for the four synthetic cases").buyer_effort_report_count, 3);
  });
  const supplier = scenarioById("kpi-002");
  await campaign([{ ...supplier, stages: [{ ...supplier.stages[0], steps: [] }] }], async ({ read }) => {
    const file = await read("tenders/kpi-002/scripted/oracle-observations.json");
    const states = file.observations.find((item) => item.evidence === "Scoped synthetic source-observation projection for missing and non-applicable fields").value;
    assert.deepEqual(states["KPI002-OPEN-A"], { started_submitted_supplier_response_effort: { status: "missing", hours: null } });
  });
});

test("effort declared during a tender run reaches the campaign KPI report from the exported image, measured and estimated apart", async () => {
  const tender = scenarioById("open-two-suppliers");
  const reference = tender.tender.fixtures.needCase;
  const stage = (id, actor, operation) => ({ id, lifecycle: "effort reporting after the tender", actor, persona: "A synthetic person.", goal: `Declare effort (${id}).`,
    steps: [{ operation, args: () => ({ case: reference, hours: id === "buyer-effort" ? "1.25" : "0.75", activity: "synthetic tender work", final_entry: "yes" }) }] });
  const scenario = { ...tender, stages: [...tender.stages,
    stage("buyer-effort", { role: "officer", identity: "officer-case-001" }, "declare_buyer_effort"),
    stage("supplier-effort", { role: "supplier-representative", identity: "supplier-amber-pine", organisation: "org-amber-pine" }, "declare_own_response_effort")] };
  await campaign([scenario], async ({ summary, directory }) => {
    assert.equal(summary.runs[0].status, "completed", JSON.stringify(summary.runs[0].stages));
    const manifestPath = join(directory, "campaign-manifest.json");
    const report = campaignKpis(loadCampaign(manifestPath));
    assert.deepEqual(report.excludedUnits, []);
    const workflow = report.datasets.scripted.workflows[tender.tender.profile.workflow];
    // A campaign runner that also posts its own labelled estimates adds to the estimated hours, never to the measured ones.
    const estimates = tender.tender.profile.declaredEffortHours ?? { buyer: 0, suppliers: {} };
    assert.deepEqual([workflow.units, workflow.buyer.observed, workflow.buyer.measuredHours, workflow.buyer.estimatedHours],
      [1, 1, 1.25, estimates.buyer]);
    assert.deepEqual([workflow.supplier.observed, workflow.supplier.measuredHours, workflow.supplier.estimatedHours],
      [1, 0.75, estimates.suppliers["org-amber-pine"] ?? 0]);
    assert.ok(workflow.supplier.started >= 1 && workflow.supplier.submitted >= 1);
    assert.deepEqual([workflow.fullFlow.observed, workflow.publicationToSignature.observed], [1, 1]);
    assert.deepEqual(compareWithRecompute(report.datasets, recomputeCampaignKpis(manifestPath, report.asOf)).differences, []);
  }, { modes: ["scripted"] });
});

test("every reporting observation declares how it is derived, and the projections are the ones the views compute themselves", () => {
  const projections = [];
  for (const id of IDS) for (const observation of scenarioById(id).contract.observations) {
    assert.deepEqual(Object.keys(observation.derivation).sort(), [...observation.evidence].sort(), id);
    for (const [evidence, derivation] of Object.entries(observation.derivation)) {
      assert.ok(["field", "projection"].includes(derivation), evidence);
      if (derivation === "projection") projections.push(evidence);
    }
  }
  assert.deepEqual(projections.sort(), [
    "Read-only KPI view projection by workflow class with applicable population, coverage, missing counts, and exclusions",
    "Read-only export of source observations and effort reports for the four synthetic cases",
    "outcome-002-guardrail-check-summary", "value-001.planning-assumptions",
  ]);
});

function sorted(value) {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]));
  return value;
}
