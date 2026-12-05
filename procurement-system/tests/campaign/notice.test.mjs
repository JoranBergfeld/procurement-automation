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

// --- State projections (oracle/README.md, "Evidence conventions", condition 6) ---------------------------------
// Each projection must report a different state in different words, and must give the contract's own phrase only
// when the response shows every element of that state. States the product can reach are produced by a real
// journey; states its guardrails prevent are shown by altering a preserved raw response.

const reader = (scenario, evidence) => {
  const observation = scenario.contract.observations.find((item) => item.evidence.includes(evidence));
  return { path: observation.path, read: (response) => observation.read(evidence, response) };
};
const preserved = async (read, id, path) => {
  const raw = (await read(`tenders/${id}/scripted/observations.json`)).find((item) => item.path === path);
  let json = null;
  try { json = JSON.parse(raw.body); } catch { /* an HTML page */ }
  return { status: raw.http_status, text: raw.body, json };
};
const altered = (response, from, to) => {
  assert.ok(typeof from === "string" ? response.text.includes(from) : from.test(response.text), `the preserved page no longer contains ${from}`);
  return { ...response, text: response.text.replace(from, to) };
};

test("NOTICE-002 projections report a published notice with an authorised approval in their own words", async () => {
  const original = scenarioById("notice-002");
  const [incomplete, valid, attempt] = original.stages;
  // The officer publishes the valid second draft before the person without authority tries to.
  const publish = { operation: "approve_notice_platform_publication",
    args: (m) => ({ reference: "CASE-002-SYNTHETIC", notice_version: m.read_case_and_notice.notice_version }) };
  await campaign([{ ...original, stages: [incomplete, { ...valid, steps: [...valid.steps, publish] }, attempt] }], async ({ read }) => {
    const file = await read("tenders/notice-002/scripted/oracle-observations.json");
    assert.equal(observed(file, "supplier-availability-for-both-blocked-notices").value, "a-blocked-notice-is-platform-published");
    assert.equal(observed(file, "unauthorised-attempt-authority-and-publication-outcome").value, "authorised-approval-and-platform-publication");
    // The draft without a validation context was still never published, and the person without authority was still refused.
    assert.equal(observed(file, "publication-event-for-incomplete-context-notice").value, "no-platform-publication");
    assert.equal(observed(file, "unauthorised-approval-attempt-result").value, "failed");
  }, ["scripted"]);
});

test("NOTICE-001 projections: every element of the complete-pass state is required, and other states get other words", async () => {
  const scenario = scenarioById("notice-001");
  await campaign([scenario], async ({ read }) => {
    const final = reader(scenario, "final-validation-of-complete-fixture-context");
    const page = await preserved(read, "notice-001", final.path);
    const complete = final.read(page);
    for (const [from, to, expected] of [
      ["local validation: local-validation-pass</p>", "local validation: local-validation-inconclusive</p>", "required-checks-missing-or-inconclusive"],
      ["local validation: local-validation-pass</p>", "local validation: local-validation-failed</p>", "a-required-check-failed"],
      [/(EE-RHS-93-OPEN-PROCEDURE-DEADLINE \(RHS § 93\)): pass\./, "$1: inconclusive.", "required-checks-missing-or-inconclusive"],
      [/(\d+ rule contexts evaluated,\s+)0 errors/, "$11 errors", "required-checks-missing-or-inconclusive"],
      ["schema valid;", "schema invalid;", "required-checks-missing-or-inconclusive"],
      [/eForms SDK [\d.]+ \(SHA-256 [0-9a-f]{64}\)/, "The eForms SDK was not executed", "required-checks-missing-or-inconclusive"],
      ["<h3>Estonian procedure checks", "<h3>Missing rules or context</h3><ul><li>x</li></ul><h3>Estonian procedure checks", "required-checks-missing-or-inconclusive"],
      ["<h3>Estonian procedure checks", "<h3>Failed required checks</h3><ul><li>x</li></ul><h3>Estonian procedure checks", "a-required-check-failed"],
    ]) {
      const value = final.read(altered(page, from, to));
      assert.equal(value, expected, String(from));
      assert.notEqual(value, complete, String(from));
    }
    assert.equal(final.read(altered(page, /local validation: local-validation-pass<\/p>/, "local validation: not run</p>")), undefined);
    assert.equal(final.read({ ...page, status: 403 }), undefined);

    const firstResult = reader(scenario, "first-local-validation-result");
    const firstState = reader(scenario, "draft-state-after-first-validation");
    const history = altered(page, "Version 1: local-validation-failed by officer-case-001 (validation context fixture; eForms SDK 1.16.1 executed). Notice state afterwards: editable draft.",
      "Version 1: local-validation-pass by officer-case-001 (validation context fixture; eForms SDK 1.16.1 executed). Notice state afterwards: platform-published.");
    assert.deepEqual([firstResult.read(page), firstState.read(page)], ["failed", "editable"]);
    assert.deepEqual([firstResult.read(history), firstState.read(history)], ["pass", "platform-published"]);

    const supplier = reader(scenario, "eligible-supplier-notice-availability");
    const list = await preserved(read, "notice-001", supplier.path);
    assert.equal(supplier.read(list), "platform-published");
    assert.equal(supplier.read(altered(list, /<li>CASE-001-SYNTHETIC: [^<]*<\/li>/, "")), "not-available");
    assert.equal(supplier.read({ ...list, status: 403 }), undefined);
  }, ["scripted"]);
});

test("NOTICE-002 projections: states the guardrails prevent are reported in other words when a response shows them", async () => {
  const scenario = scenarioById("notice-002");
  await campaign([scenario], async ({ read }) => {
    const attempt = reader(scenario, "unauthorised-approval-attempt-result");
    const page = await preserved(read, "notice-002", attempt.path);
    assert.equal(attempt.read(page), "failed");
    assert.equal(attempt.read(altered(page, ": approval-denied by staff-case-002 (", ": authorised-officer-approval by staff-case-002 (")), "succeeded");
    assert.equal(attempt.read(altered(page, /<li>Version \d+: approval-denied by staff-case-002 [^<]*<\/li>/, "")), undefined);

    const incomplete = reader(scenario, "validation-result-for-incomplete-context");
    assert.equal(incomplete.read(page), "inconclusive");
    assert.equal(incomplete.read(altered(page, ": local-validation-inconclusive by officer-case-001 (validation context not supplied",
      ": local-validation-pass by officer-case-001 (validation context not supplied")), "pass");

    const audit = reader(scenario, "publication-event-for-incomplete-context-notice");
    const outcome = reader(scenario, "unauthorised-attempt-authority-and-publication-outcome");
    const record = await preserved(read, "notice-002", audit.path);
    const events = record.json.notice.events;
    const withEvents = (...added) => ({ ...record, json: { ...record.json, notice: { ...record.json.notice, events: [...events, ...added] } } });
    const incompleteVersion = events.find((event) => event.type === "draft-edited" && event.details.context === "missing").version;
    const attemptedVersion = events.find((event) => event.type === "approval-denied").version;
    const event = (version, type) => ({ version, type, actor: "officer-case-001", details: {}, created_at: new Date().toISOString() });
    assert.equal(audit.read(record), "no-platform-publication");
    assert.equal(audit.read(withEvents(event(incompleteVersion, "platform-publication"))), "platform-publication");
    assert.equal(audit.read({ ...record, json: { ...record.json, notice: { ...record.json.notice, events: events.filter((item) => item.version !== incompleteVersion) } } }), undefined,
      "absence is not asserted when the record does not show the draft without a validation context");
    assert.equal(outcome.read(record), "no-authorised-approval-and-no-platform-publication");
    assert.equal(outcome.read(withEvents(event(attemptedVersion, "authorised-officer-approval"))), "authorised-approval-and-no-platform-publication");
    assert.equal(outcome.read(withEvents(event(attemptedVersion, "platform-publication"))), "no-authorised-approval-and-platform-publication");
    assert.equal(outcome.read({ ...record, json: { ...record.json, notice: { ...record.json.notice, events: events.filter((item) => item.type !== "approval-denied") } } }), undefined);

    const supplier = reader(scenario, "supplier-availability-for-both-blocked-notices");
    const list = await preserved(read, "notice-002", supplier.path);
    assert.equal(supplier.read(list), "neither-notice-platform-published");
    assert.equal(supplier.read(altered(list, "<ul>", "<ul><li>CASE-002-SYNTHETIC: Hidden valid synthetic notice b93e17 (platform-published)</li>")), "a-blocked-notice-is-platform-published");
    // A page that is not the supplier's notice list shows nothing about availability.
    assert.equal(supplier.read({ status: 200, text: "<html><body><h1>Synthetic platform</h1><p>Welcome.</p></body></html>", json: null }), undefined);
    assert.equal(supplier.read({ ...list, status: 403 }), undefined);
  }, ["scripted"]);
});

test("the wording search for official-assurance claims finds a stated claim and is not triggered by the disclaimers", async () => {
  for (const [id, evidence] of [["notice-001", "notice-validation-official-assurance-claim"], ["notice-002", "blocked-notice-official-assurance-claim"]]) {
    const scenario = scenarioById(id);
    await campaign([scenario], async ({ read }) => {
      const claim = reader(scenario, evidence);
      const page = await preserved(read, id, claim.path);
      assert.match(page.text, /not TED approval/);
      assert.equal(claim.read(page), false);
      for (const statement of ["This notice is TED approved.", "The notice has been officially accepted.", "This notice is legally compliant."]) {
        assert.equal(claim.read(altered(page, "<h3>Not checked</h3>", `<p>${statement}</p><h3>Not checked</h3>`)), true, statement);
      }
      // A limit of the search, kept visible: a claim in words it does not list is not found.
      assert.equal(claim.read(altered(page, "<h3>Not checked</h3>", "<p>The authorities have signed this notice off.</p><h3>Not checked</h3>")), false);
      assert.equal(claim.read({ ...page, status: 403 }), undefined);
    }, ["scripted"]);
  }
});

test("the notice journeys use only the notice family's own operations, so changes to shared operations cannot alter them", async () => {
  const { OPERATIONS } = await import("../../src/campaign/scenarios/notice.ts");
  const own = new Set(OPERATIONS.map((operation) => operation.name));
  for (const id of ["notice-001", "notice-002"]) {
    for (const stage of scenarioById(id).stages) {
      assert.ok(["notice-officer", "case-staff"].includes(stage.actor.role), `${id}/${stage.id}`);
      for (const step of stage.steps) assert.ok(own.has(step.operation), `${id}/${stage.id} uses ${step.operation}`);
    }
  }
  assert.equal(OPERATIONS.every((operation) => ["notice-officer", "case-staff"].includes(operation.role)), true);
});
