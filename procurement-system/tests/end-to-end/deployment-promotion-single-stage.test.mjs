import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promote } from "../../src/deployment/promotion.ts";

// PROCUREMENT_SQL_IDENTITY_SPLIT=disabled, the default: the single-stage promotion exactly as it ran before the split, in
// which the release identity provisions SQL too. These tests are main's (85fa89c) unchanged; the split is in
// deployment-promotion.test.mjs. Remove this file with single-stage/ once every environment is cut over (#192).

const digest = "sha256:" + "a".repeat(64);
const image = `crsynthetic.azurecr.io/procurement/officer-workspace@${digest}`;
const subscriptionId = "00000000-0000-0000-0000-000000000000";

function fakeAzure({ failVerification = {}, journeyStatus = "Succeeded", migrationStatus = "Succeeded", bootstrapStatus = "Succeeded", grantStatus = "Succeeded", releaseImage = () => image } = {}) {
  const calls = [];
  const starts = new Map();
  let tick = 0;
  const runner = async (command, args) => {
    calls.push([command, ...args].join(" "));
    const env = args[args.indexOf("-e") + 1];
    if (command === "gh") {
      const kind = args.includes("--predicate-type") ? "spdx" : "provenance";
      return failVerification[kind] ? { exitCode: 1, stdout: "", stderr: "no matching attestation" } : { exitCode: 0, stdout: "[]", stderr: "" };
    }
    if (command === "azd" && args[0] === "env" && args[1] === "get-values") {
      const current = calls.filter((c) => c.startsWith("azd env get-values")).length;
      return { exitCode: 0, stdout: JSON.stringify({
        AZURE_RESOURCE_GROUP: `rg-${args[args.indexOf("-e") + 1]}`, JOURNEY_JOB_NAME: `job-${current}`, RELEASE_IMAGE: releaseImage(current),
        SQL_BOOTSTRAP_JOB_NAME: `sql-${current}-bootstrap`, SQL_MIGRATION_JOB_NAME: `sql-${current}-migrate`,
        SQL_RUNTIME_PROBE_JOB_NAME: `sql-${current}-probe-runtime`, SQL_MIGRATION_PROBE_JOB_NAME: `sql-${current}-probe-migration`,
      }), stderr: "" };
    }
    if (command === "az" && args.includes("start")) {
      const job = args[args.indexOf("--name") + 1];
      starts.set(job, (starts.get(job) ?? 0) + 1);
      return { exitCode: 0, stdout: JSON.stringify({ name: "exec-1" }), stderr: "" };
    }
    if (command === "az" && args.includes("execution")) {
      const job = args[args.indexOf("--name") + 1];
      const status = job.endsWith("-migrate") ? migrationStatus : job.endsWith("-bootstrap") ? (starts.get(job) > 1 ? grantStatus : bootstrapStatus) : job.startsWith("sql-") ? "Succeeded" : journeyStatus;
      return { exitCode: 0, stdout: JSON.stringify({ properties: { status } }), stderr: "" };
    }
    void env;
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  const clock = () => new Date(Date.UTC(2026, 11, 4, 12, 0, tick++)).toISOString();
  return { calls, runner, clock };
}

test("promotion verifies both attestations before provisioning each environment, in order", async () => {
  const azure = fakeAzure();
  const records = [];
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: (r) => records.push(r),
  });

  assert.equal(result.status, "promoted");
  const provisions = azure.calls.filter((c) => c.startsWith("azd provision")).map((c) => c.split(" ")[3]);
  assert.deepEqual(provisions, ["test", "test", "qualification", "qualification", "prod-sim", "prod-sim"]);
  for (const environment of ["test", "qualification", "prod-sim"]) {
    const provisionAt = azure.calls.indexOf(`azd provision -e ${environment} --no-prompt`);
    const verifications = azure.calls
      .map((c, i) => [c, i])
      .filter(([c, i]) => c.startsWith(`gh attestation verify oci://${image}`) && i < provisionAt);
    assert.ok(verifications.some(([c]) => c.includes("--predicate-type https://spdx.dev/Document/v2.3")), environment);
    assert.ok(verifications.some(([c]) => !c.includes("--predicate-type")), environment);
  }
  assert.ok(azure.calls.includes(`azd env set PROCUREMENT_IMAGE_REFERENCE ${image} -e prod-sim`));
  assert.ok(azure.calls.every((c) => !c.startsWith("az ") || c.includes(`--subscription ${subscriptionId}`)));
  assert.deepEqual(records.map((r) => [r.environment, r.step, r.outcome]), ["test", "qualification", "prod-sim"].flatMap((environment) => [
    [environment, "attestation-verification", "verified"], [environment, "provision", "succeeded"],
    [environment, "storage-bootstrap", "Succeeded"], [environment, "schema-migration", "Succeeded"], [environment, "storage-grants", "Succeeded"],
    [environment, "provision", "succeeded"],
    [environment, "datastore-probe", "Succeeded"], [environment, "datastore-probe", "Succeeded"],
    [environment, "private-journey", "Succeeded"],
  ]));
  assert.deepEqual(records.filter((r) => r.step === "provision").map((r) => r.details),
    ["test", "qualification", "prod-sim"].flatMap(() => [{ phase: "datastore", release_image: image }, { phase: "application", release_image: image }]));
  assert.ok(records.every((r) => r.image === image && r.recorded_by === "promotion-pipeline"));
});

test("each stage migrates the schema, including its replication wait, before the application revision is provisioned", async () => {
  const azure = fakeAzure();
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  });
  assert.equal(result.status, "promoted");
  for (const environment of ["test", "qualification"]) {
    const datastorePhase = azure.calls.indexOf(`azd env set PROCUREMENT_DEPLOYMENT_PHASE datastore -e ${environment}`);
    const firstProvision = azure.calls.indexOf(`azd provision -e ${environment} --no-prompt`, datastorePhase);
    const migrate = azure.calls.findIndex((c, i) => i > firstProvision && /job start --name sql-\d+-migrate /.test(c) && c.includes(`rg-${environment} `));
    const applicationPhase = azure.calls.indexOf(`azd env set PROCUREMENT_DEPLOYMENT_PHASE application -e ${environment}`);
    const secondProvision = azure.calls.indexOf(`azd provision -e ${environment} --no-prompt`, firstProvision + 1);
    const probe = azure.calls.findIndex((c, i) => i > secondProvision && /job start --name sql-\d+-probe-runtime /.test(c));
    const regrant = azure.calls.findIndex((c, i) => i > migrate && /job start --name sql-\d+-bootstrap /.test(c) && c.includes(`rg-${environment} `));
    assert.ok(migrate < regrant && regrant < applicationPhase, `${environment}: grants on tables the migration created must precede the application`);
    assert.ok(datastorePhase >= 0 && datastorePhase < firstProvision, `${environment}: the first provision must exclude the application`);
    assert.ok(firstProvision < migrate && migrate < applicationPhase && applicationPhase < secondProvision && secondProvision < probe,
      `${environment}: migration must finish before the application revision is provisioned`);
    // The image is set once per stage; the migration job and the revision are deployed from the same attested digest.
    assert.equal(azure.calls.filter((c) => c === `azd env set PROCUREMENT_IMAGE_REFERENCE ${image} -e ${environment}`).length, 1);
    assert.ok(!azure.calls.slice(firstProvision, secondProvision).some((c) => c.startsWith("azd env set PROCUREMENT_IMAGE_REFERENCE")));
  }
});

for (const [failed, options] of [["storage-bootstrap", { bootstrapStatus: "Failed" }], ["schema-migration", { migrationStatus: "Failed" }], ["schema-migration", { migrationStatus: "Running" }], ["storage-grants", { grantStatus: "Failed" }]]) {
  test(`a ${options.migrationStatus === "Running" ? "timed-out" : "failed"} ${failed} stops the stage before any application revision is provisioned`, async () => {
    const azure = fakeAzure(options);
    const records = [];
    const result = await promote({
      image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
      runner: azure.runner, clock: azure.clock, record: (record) => records.push(record), journeyPollAttempts: 3, sleep: async () => {},
    });
    assert.equal(result.status, "stopped");
    assert.equal(result.stopped_at, "test");
    assert.equal(records.at(-1).step, failed);
    assert.deepEqual(azure.calls.filter((c) => c.startsWith("azd provision")), ["azd provision -e test --no-prompt"]);
    assert.ok(!azure.calls.includes("azd env set PROCUREMENT_DEPLOYMENT_PHASE application -e test"));
  });
}

test("a provision whose release output is not the attested digest stops the stage", async () => {
  const other = `crsynthetic.azurecr.io/procurement/officer-workspace@sha256:${"c".repeat(64)}`;
  for (const [mismatch, expectedProvisions, phase] of [[1, 1, "datastore"], [2, 2, "application"]]) {
    const azure = fakeAzure({ releaseImage: (call) => (call === mismatch ? other : image) });
    const records = [];
    const result = await promote({
      image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test"],
      runner: azure.runner, clock: azure.clock, record: (record) => records.push(record),
    });
    assert.equal(result.status, "stopped");
    assert.equal(azure.calls.filter((c) => c.startsWith("azd provision")).length, expectedProvisions);
    assert.deepEqual([records.at(-1).step, records.at(-1).outcome, records.at(-1).details.phase], ["provision", "release-image-mismatch", phase]);
    if (phase === "datastore") assert.ok(!azure.calls.some((c) => c.includes("job start")), "no job runs an unattested image");
    else assert.ok(!azure.calls.some((c) => /job start --name (sql-2-probe|job-)/.test(c)));
  }
});

test("the dry-run plan prints every stage with the migration before the application revision", () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/promote.mjs", import.meta.url)),
    "--image", image, "--agent-version", "DEPLOY-001-AGENT-V1", "--environments", "test,qualification"], { encoding: "utf8" });
  const plan = output.split(/\r?\n/).filter((line) => line.startsWith("[dry-run] "));
  const steps = plan.flatMap((line) => {
    const environment = /(?:-e |<)(test|qualification)\b/.exec(line)?.[1];
    if (line.includes("PROCUREMENT_DEPLOYMENT_PHASE")) return [`${environment}:phase-${line.split(" ")[5]}`];
    if (line.includes("azd provision")) return [`${environment}:provision`];
    const job = /job start --name <(\w[\w-]*)>/.exec(line)?.[1];
    return job ? [`${environment}:${job}`] : [];
  });
  assert.deepEqual(steps, ["test", "qualification"].flatMap((environment) => [
    `${environment}:phase-datastore`, `${environment}:provision`, `${environment}:bootstrap-job`, `${environment}:migration-job`, `${environment}:bootstrap-job`,
    `${environment}:phase-application`, `${environment}:provision`,
    `${environment}:runtime-probe-job`, `${environment}:migration-probe-job`, `${environment}:journey-job`,
  ]));
  assert.match(output, /Dry run only: nothing executed, no evidence recorded/);
});

test("a failed SBOM verification stops promotion before any provisioning", async () => {
  const azure = fakeAzure({ failVerification: { spdx: true } });
  const records = [];
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: (r) => records.push(r),
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stopped_at, "test");
  assert.equal(azure.calls.filter((c) => c.startsWith("azd provision")).length, 0);
  assert.deepEqual(records.at(-1).outcome, "verification-failed");
});

test("a failed private journey stops promotion to later environments", async () => {
  const azure = fakeAzure({ journeyStatus: "Failed" });
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stopped_at, "test");
  assert.deepEqual(azure.calls.filter((c) => c.startsWith("azd provision")), ["azd provision -e test --no-prompt", "azd provision -e test --no-prompt"]);
});

test("environments must follow the test, qualification, prod-sim promotion order", async () => {
  const azure = fakeAzure();
  await assert.rejects(promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["qualification", "test"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  }), /order/);
  await assert.rejects(promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["production"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  }), /order/);
  assert.equal(azure.calls.length, 0);
});

test("a failed schema migration stops before either probe or private journey runs", async () => {
  const azure = fakeAzure({ migrationStatus: "Failed" });
  const records = [];
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
    runner: azure.runner, clock: azure.clock, record: (record) => records.push(record),
  });
  assert.equal(result.status, "stopped");
  assert.equal(records.at(-1).step, "schema-migration");
  assert.ok(!azure.calls.some((call) => call.includes("job start --name job-") || call.includes("job start --name sql-1-probe")));
});

test("single-stage is the default and records every step in the release resource group, never a data scope", async () => {
  const azure = fakeAzure();
  const records = [];
  const result = await promote({ image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test"], runner: azure.runner, clock: azure.clock, record: (r) => records.push(r) });
  assert.equal(result.status, "promoted");
  assert.ok(azure.calls.includes("azd env set PROCUREMENT_SQL_IDENTITY_SPLIT disabled -e test"));
  assert.ok(!azure.calls.some((c) => c.startsWith("az deployment") || c.includes("-data")));
  assert.ok(azure.calls.filter((c) => c.includes("job start")).every((c) => c.includes("--resource-group rg-test --")));
  assert.ok(records.every((r) => !r.details || !("scope" in r.details)), "ledger records keep their single-stage shape");
});

test("single-stage promotion rejects split-only stages and an unknown split mode before running anything", async () => {
  const azure = fakeAzure();
  const base = { image, agentVersion: "v", subscriptionId, environments: ["test"], runner: azure.runner, clock: azure.clock, record: () => {} };
  await assert.rejects(promote({ ...base, stages: ["release"] }), /only when the SQL identity split is enabled/);
  await assert.rejects(promote({ ...base, sqlIdentitySplit: "disabled", releaseResourceGroup: "rg-test" }), /only when the SQL identity split is enabled/);
  await assert.rejects(promote({ ...base, sqlIdentitySplit: "on" }), /SQL identity split must be one of disabled, enabled/);
  assert.equal(azure.calls.length, 0);
});
