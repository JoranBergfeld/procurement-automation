import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const root = fileURLToPath(new URL("../..", import.meta.url));
const workflow = (name) => parse(readFileSync(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), "utf8"));

test("the seeded-defect lane runs on a throwaway runner with no route to a registry, identity or environment", () => {
  const lane = workflow("seeded-defect-lane");
  assert.deepEqual(lane.permissions, { contents: "read" });
  assert.equal(lane.on.workflow_call, undefined, "promotion must not be able to reuse the lane or read outputs from it");
  assert.deepEqual(Object.keys(lane.jobs), ["lane"]);
  const job = lane.jobs.lane;
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job.environment, undefined, "protected deployment environments hold the only Azure identities");
  assert.equal(job.permissions, undefined);
  assert.equal(job.outputs, undefined);
  const text = JSON.stringify(lane);
  for (const forbidden of ["id-token", "attestations", "packages", "secrets.", "vars.", "azure/", "docker/", "az ", "azd ", "docker ", "deploy:promote"]) {
    assert.ok(!text.includes(forbidden), `the lane must not reference ${forbidden}`);
  }
  for (const step of job.steps) {
    if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    assert.equal(step["continue-on-error"], undefined);
  }
  assert.equal(job.steps.find((s) => s.uses?.startsWith("actions/checkout@")).with["persist-credentials"], false);
  const run = job.steps.find((s) => /tests\/seeded-defects\/run\.mjs/.test(s.run ?? ""));
  assert.match(run.run, /node tests\/seeded-defects\/run\.mjs \.seeded-evidence-ci/);
  const evidence = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(evidence.if, "always()");
  assert.equal(evidence.with["if-no-files-found"], "error");
  assert.equal(evidence.with["include-hidden-files"], true);
  assert.match(evidence.with.path, /procurement-system\/\.seeded-evidence-ci/);
});

test("promotion takes nothing from the lane and ships only committed product source", () => {
  for (const name of ["attested-promotion", "promote-environment"]) {
    const definition = workflow(name);
    const text = JSON.stringify(definition);
    for (const forbidden of ["seeded", "workflow_run"]) {
      assert.ok(!text.includes(forbidden), `${name} must not consume ${forbidden}`);
    }
    // Promotion may download only what an earlier job of the same run uploaded (the attested shared bundle and its
    // plan, #181): an exact name carrying this run's ID and attempt, never another run, repository or the lane.
    const steps = Object.values(definition.jobs).flatMap((job) => job.steps ?? []);
    const uploaded = steps.filter((step) => step.uses?.startsWith("actions/upload-artifact@")).map((step) => step.with?.name);
    for (const step of steps.filter((s) => s.uses?.startsWith("actions/download-artifact@"))) {
      const inputs = step.with ?? {};
      assert.deepEqual(Object.keys(inputs).sort(), ["name", "path"], `${name} downloads by exact name only`);
      assert.match(inputs.name, /-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}$/, `${name} downloads only this run's artifacts`);
      assert.ok(uploaded.includes(inputs.name), `${name} downloads ${inputs.name}, which it does not upload itself`);
    }
  }
  const copies = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8").split(/\r?\n/).filter((line) => line.startsWith("COPY"));
  // The eForms build stage copies only the pinned SDK lock and its preparation script; the final stage adds its output.
  assert.deepEqual(copies, [
    "COPY package.json package-lock.json ./",
    "COPY scripts/prepare-eforms-sdk.mjs ./scripts/prepare-eforms-sdk.mjs",
    "COPY src/eforms/eforms-sdk.lock.json ./src/eforms/eforms-sdk.lock.json",
    "COPY package.json package-lock.json ./",
    "COPY src ./src",
    "COPY --from=eforms /app/.eforms-sdk ./.eforms-sdk",
  ]);
});

test("the promotion command accepts only attestations signed by the promotion workflow itself", () => {
  const image = `registry.example/procurement/officer-workspace@sha256:${"a".repeat(64)}`;
  const plan = spawnSync(process.execPath, ["scripts/promote.mjs", "--image", image, "--agent-version", "synthetic", "--environments", "test"],
    { cwd: root, encoding: "utf8" });
  assert.equal(plan.status, 0, plan.stderr);
  const verifications = plan.stdout.split("\n").filter((line) => line.includes("gh attestation verify"));
  assert.equal(verifications.length, 2);
  for (const line of verifications) {
    assert.match(line, /--signer-workflow JoranBergfeld\/procurement-automation\/\.github\/workflows\/attested-promotion\.yml(\s|$)/);
  }
});

test("the browser journey workflow cannot skip the browser and always keeps its evidence", () => {
  const journey = workflow("workspace-accessibility-journey");
  assert.deepEqual(journey.permissions, { contents: "read" });
  const job = journey.jobs.journey;
  assert.equal(job["runs-on"], "ubuntu-latest");
  assert.equal(job.environment, undefined);
  const run = job.steps.find((s) => /bilingual-browser\.test\.mjs/.test(s.run ?? ""));
  assert.equal(run.env.REQUIRE_BROWSER, "1", "a missing browser must fail the job, not skip the journey");
  assert.equal(run.env.BILINGUAL_EVIDENCE_DIR, "${{ runner.temp }}/bilingual-evidence");
  const evidence = job.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
  assert.equal(evidence.if, "always()");
  assert.equal(evidence.with.path, "${{ runner.temp }}/bilingual-evidence");
  assert.equal(evidence.with["if-no-files-found"], "error");
  for (const step of job.steps) {
    if (step.uses) assert.match(step.uses, /^[\w-]+\/[\w-]+@[0-9a-f]{40}$/);
    assert.equal(step["continue-on-error"], undefined);
    assert.ok(!JSON.stringify(step).includes("secrets."));
  }
});
