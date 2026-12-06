import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const script = fileURLToPath(new URL("../../scripts/campaign-publish.mjs", import.meta.url));

async function publish(layout) {
  const root = await mkdtemp(join(tmpdir(), "campaign-publish-"));
  try {
    for (const [path, content] of Object.entries(layout)) {
      await mkdir(join(root, "profiles", ...path.split("/").slice(0, -1)), { recursive: true });
      await writeFile(join(root, "profiles", ...path.split("/")), JSON.stringify(content));
    }
    await promisify(execFile)(process.execPath, [script, "--profiles", join(root, "profiles"), "--attempt", "1", "--output", join(root, "out"),
      "--environment", "prod-sim", "--requested", "both", "--commit", "0".repeat(40), "--ci-local-job", "success", "--deployed-job", "skipped"]);
    const read = async (name) => JSON.parse(await readFile(join(root, "out", name), "utf8"));
    const outcomes = {};
    for (const profile of ["ci-local", "deployed"]) outcomes[profile] = await read(`stage-outcomes-${profile}.json`).catch(() => null);
    return { result: await read("campaign-result.json"), visible: await read("visible-results.json"), outcomes };
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("a profile judged only by the oracle-side entry point is reported as judged, and a profile without any result is not", async () => {
  const { result, visible } = await publish({
    // The browser journeys leave no campaign summary, so the product-side step finds nothing of its own to judge.
    "campaign-oracle-ci-local-1/campaign-oracle-result.json": { evidence_found: false, status_counts: {} },
    "campaign-oracle-ci-local-1/visible-results.json": [],
    "campaign-oracle-ci-local-1/oracle-campaign/UIJOURNEYS/visible-results.json": [
      { scenario_id: "UI-001", contract_sha256: "a".repeat(64), status: "inconclusive", campaign_profile: "ci-local" }],
  });
  assert.equal(result.profiles["ci-local"].status, "judged");
  assert.equal(result.profiles["ci-local"].visible_results_judged_by, "oracle.campaign");
  assert.equal(result.profiles.deployed.status, "no-result");
  assert.deepEqual(visible.map((entry) => [entry.scenario_id, entry.status, entry.campaign_id, entry.campaign_profile]),
    [["UI-001", "inconclusive", "UIJOURNEYS", "ci-local"]]);
});

test("each profile's stage outcomes are published next to the result, and a profile without them publishes none", async () => {
  const stageOutcomes = { content_free: true, runs: [{ scenario_id: "case-001", mode: "scripted", status: "completed", stages: [] }] };
  const { result, outcomes } = await publish({
    "campaign-oracle-ci-local-1/campaign-oracle-result.json": { evidence_found: true, status_counts: {} },
    "campaign-oracle-ci-local-1/stage-outcomes.json": stageOutcomes,
  });
  assert.deepEqual(outcomes["ci-local"], stageOutcomes);
  assert.equal(outcomes.deployed, null);
  assert.equal(result.profiles["ci-local"].stage_outcomes, "stage-outcomes-ci-local.json");
  assert.equal(result.profiles.deployed.stage_outcomes, null);
});

test("a profile whose oracle steps found no evidence at all is reported as no-evidence", async () => {
  const { result, visible } = await publish({
    "campaign-oracle-ci-local-1/campaign-oracle-result.json": { evidence_found: false, status_counts: {} },
    "campaign-oracle-ci-local-1/visible-results.json": [],
  });
  assert.equal(result.profiles["ci-local"].status, "no-evidence");
  assert.deepEqual(visible, []);
});
