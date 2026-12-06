import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withProduct } from "./support.mjs";
import { deriveScenario, runVariant } from "../../src/campaign/held-out-variant.ts";
import { scenarioById } from "../../src/campaign/registry.ts";

// A public sample variant of the worked example: the same journey with a different need and quantities.
const variant = (steps) => ({ format: "held-out-variant/v1", base_scenario: "case-001", stages: { "create-correct-approve": { steps } } });
const steps = [
  { operation: "create_case_with_prepared_draft", args: { reference: "CASE-001-SYNTHETIC", need: "30 sample folders variant-test-need", draft_quantity: "25" } },
  { operation: "read_case", args: { reference: "CASE-001-SYNTHETIC" } },
  { operation: "correct_requirements", args: { reference: "CASE-001-SYNTHETIC", quantity: "30", description: "Thirty sample folders" } },
  { operation: "approve_requirements", args: { reference: "CASE-001-SYNTHETIC" } },
];

async function run(document) {
  const directory = mkdtempSync(join(tmpdir(), "held-out-variant-test-"));
  try {
    let result;
    await withProduct(async (target) => { result = await runVariant(document, { target, evidenceDir: directory }); });
    return result;
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
const observed = (result, evidence) => result.observations.find((item) => item.evidence === evidence);

test("a variant runs the base scenario's journey with other inputs and is observed through the base scenario's own views", async () => {
  const result = await run(variant(steps));
  assert.equal(result.status, "completed");
  assert.equal(observed(result, "requirements.version.CASE-001-REQ-V1.quantity").value, 25);
  assert.equal(observed(result, "requirements.version.CASE-001-REQ-V2.quantity").value, 30);
  assert.equal(observed(result, "requirements.status").value, "approved");
  assert.equal(observed(result, "requirements.status").source.identity, "auditor-case-001");
  // Exactly the public scenario's evidence names: the variant adds no observation of its own.
  assert.deepEqual(result.observations.map((item) => item.evidence).sort(),
    scenarioById("case-001").contract.observations.flatMap((item) => item.evidence).sort());
  assert.equal(result.contract_id, "CASE-001");
});

test("a step may take a value from an earlier result, and a missing value ends the journey as incomplete", async () => {
  const publish = { operation: "publish_case_limits", args: { tender: "SYN-LIMIT-001", policy_version: { $from: "read_case_limits.system_policy.version" },
    maximum_total_value_eur: "70000", maximum_negotiation_adjustment_eur: "9000" } };
  const limits = (list) => ({ format: "held-out-variant/v1", base_scenario: "limit-001", stages: { "narrow-and-publish": { steps: list } } });
  const chained = await run(limits([{ operation: "read_case_limits", args: { tender: "SYN-LIMIT-001" } }, publish]));
  assert.equal(chained.status, "completed");
  assert.match(JSON.stringify(observed(chained, "effective-limits").value), /70000/);
  const missing = await run(limits([publish]));
  assert.equal(missing.status, "incomplete");
});

test("a variant cannot name another stage, an unknown operation, another role's operation or a scenario without a contract", () => {
  const base = scenarioById("case-001");
  assert.throws(() => deriveScenario(base, { ...variant(steps), stages: { "no-such-stage": { steps } } }), /unknown stage/);
  assert.throws(() => deriveScenario(base, variant([{ operation: "no_such_operation", args: {} }])), /unknown operation/);
  const other = scenarioById("limit-001").stages.find((stage) => stage.actor.role !== base.stages[0].actor.role).steps[0].operation;
  assert.throws(() => deriveScenario(base, variant([{ operation: other, args: {} }])), /not an operation of/);
  assert.throws(() => deriveScenario(base, { ...variant(steps), format: "something-else" }), /format/);
  assert.throws(() => deriveScenario(base, variant([{ operation: "read_case", args: { reference: 12 } }])), /argument/);
  const derived = deriveScenario(base, variant(steps));
  assert.deepEqual(derived.contract.observations, base.contract.observations);
  assert.equal(derived.stages[0].actor, base.stages[0].actor);
});
