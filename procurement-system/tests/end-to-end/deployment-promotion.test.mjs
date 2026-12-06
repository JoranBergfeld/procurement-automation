import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseImageReference, promote } from "../../src/deployment/promotion.ts";

// PROCUREMENT_SQL_IDENTITY_SPLIT=enabled: the release and data stages. The default single-stage promotion is covered by
// deployment-promotion-single-stage.test.mjs.

const digest = "sha256:" + "a".repeat(64);
const image = `crsynthetic.azurecr.io/procurement/officer-workspace@${digest}`;
const subscriptionId = "00000000-0000-0000-0000-000000000000";

function fakeAzure({ failVerification = {}, journeyStatus = "Succeeded", migrationStatus = "Succeeded", bootstrapStatus = "Succeeded", grantStatus = "Succeeded", releaseImage = () => image } = {}) {
  const calls = [];
  const deployments = [];
  let outputs = 0;
  const starts = new Map();
  let tick = 0;
  const runner = async (command, args, env) => {
    calls.push([command, ...args].join(" "));
    if (command === "gh") {
      const kind = args.includes("--predicate-type") ? "spdx" : "provenance";
      return failVerification[kind] ? { exitCode: 1, stdout: "", stderr: "no matching attestation" } : { exitCode: 0, stdout: "[]", stderr: "" };
    }
    if (command === "azd" && args[0] === "env" && args[1] === "get-values") {
      return { exitCode: 0, stdout: JSON.stringify({ AZURE_RESOURCE_GROUP: `rg-${args[args.indexOf("-e") + 1]}`, RELEASE_IMAGE: releaseImage(++outputs) }), stderr: "" };
    }
    if (command === "az" && args[0] === "deployment") {
      deployments.push({ group: args[args.indexOf("--resource-group") + 1], env });
      const current = ++outputs;
      const values = {
        RELEASE_IMAGE: releaseImage(current), JOURNEY_JOB_NAME: `job-${current}`,
        SQL_BOOTSTRAP_JOB_NAME: `sql-${current}-bootstrap`, SQL_MIGRATION_JOB_NAME: `sql-${current}-migrate`,
        SQL_RUNTIME_PROBE_JOB_NAME: `sql-${current}-probe-runtime`, SQL_MIGRATION_PROBE_JOB_NAME: `sql-${current}-probe-migration`,
      };
      return { exitCode: 0, stdout: JSON.stringify({ properties: { outputs: Object.fromEntries(Object.entries(values).map(([k, value]) => [k, { type: "String", value }])) } }), stderr: "" };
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
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  const clock = () => new Date(Date.UTC(2026, 11, 4, 12, 0, tick++)).toISOString();
  return { calls, deployments, runner, clock };
}

const dataDeploy = (environment, phase) => `az deployment group create --resource-group rg-${environment}-data --subscription ${subscriptionId} --name procurement-${environment}-data-${phase}`;
test("tag-only and malformed image references are rejected", () => {
  assert.throws(() => parseImageReference("crsynthetic.azurecr.io/procurement/officer-workspace:latest"), /digest/);
  assert.throws(() => parseImageReference("crsynthetic.azurecr.io/procurement/officer-workspace:v1@sha256:abc"), /digest/);
  assert.deepEqual(parseImageReference(image), {
    registry: "crsynthetic.azurecr.io",
    repository: "procurement/officer-workspace",
    digest,
    reference: image,
  });
});

test("promotion verifies both attestations before provisioning each environment, in order", async () => {
  const azure = fakeAzure();
  const records = [];
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: (r) => records.push(r),
  });

  assert.equal(result.status, "promoted");
  const provisions = azure.calls.filter((c) => c.startsWith("azd provision") || c.startsWith("az deployment")).map((c) => /(?:-e |rg-)([a-z-]+?)(?:-data)? /.exec(c)[1]);
  assert.deepEqual(provisions, ["test", "qualification", "prod-sim"].flatMap((e) => [e, e, e]));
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
    [environment, "provision", "succeeded"],
    [environment, "storage-bootstrap", "Succeeded"], [environment, "schema-migration", "Succeeded"], [environment, "storage-grants", "Succeeded"],
    [environment, "provision", "succeeded"],
    [environment, "datastore-probe", "Succeeded"], [environment, "datastore-probe", "Succeeded"],
    [environment, "private-journey", "Succeeded"],
  ]));
  assert.deepEqual(records.filter((r) => r.step === "provision").map((r) => r.details),
    ["test", "qualification", "prod-sim"].flatMap(() => [
      { scope: "release", release_image: image },
      { scope: "data", phase: "datastore", release_image: image },
      { scope: "data", phase: "application", release_image: image },
    ]));
  assert.ok(records.every((r) => r.image === image && r.recorded_by === "promotion-pipeline"));
});

test("SQL-capable jobs run only in the data scope; the release scope runs only the journey", async () => {
  const azure = fakeAzure();
  await promote({ sqlIdentitySplit: "enabled", image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test"], runner: azure.runner, clock: azure.clock, record: () => {} });
  const starts = azure.calls.filter((c) => c.includes("job start"));
  assert.ok(starts.length > 0);
  for (const start of starts) {
    if (start.includes("--name sql-")) assert.match(start, /--resource-group rg-test-data /);
    else assert.match(start, /--name job-\d+ --resource-group rg-test --/);
  }
  assert.deepEqual(azure.deployments.map((d) => [d.group, d.env.PROCUREMENT_DEPLOYMENT_PHASE, d.env.PROCUREMENT_RELEASE_RESOURCE_GROUP, d.env.PROCUREMENT_IMAGE_REFERENCE]),
    [["rg-test-data", "datastore", "rg-test", image], ["rg-test-data", "application", "rg-test", image]]);
  assert.ok(azure.calls.filter((c) => c.startsWith("az deployment")).every((c) => c.includes("--parameters infrastructure/data.bicepparam")));
  assert.ok(!azure.calls.some((c) => c.includes("PROCUREMENT_DEPLOYMENT_PHASE")), "the release provision carries no SQL phase");
});

test("the release stage alone never deploys the data scope or starts a job", async () => {
  const azure = fakeAzure();
  const result = await promote({ sqlIdentitySplit: "enabled", image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test"], stages: ["release"], runner: azure.runner, clock: azure.clock, record: () => {} });
  assert.equal(result.status, "promoted");
  assert.deepEqual(azure.calls.filter((c) => c.startsWith("azd provision")), ["azd provision -e test --no-prompt"]);
  assert.ok(!azure.calls.some((c) => c.startsWith("az deployment") || c.includes("job start") || c.includes("-data")));
});

test("the data stage alone re-verifies the digest and deploys only the release group's data scope", async () => {
  const azure = fakeAzure();
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["qualification"], stages: ["data"],
    releaseResourceGroup: "rg-procurement-qualification-synthetic", runner: azure.runner, clock: azure.clock, record: () => {},
  });
  assert.equal(result.status, "promoted");
  assert.ok(azure.calls[0].startsWith("gh attestation verify"));
  assert.ok(!azure.calls.some((c) => c.startsWith("azd ")), "the data custodian does not run azd for the release scope");
  assert.deepEqual([...new Set(azure.deployments.map((d) => d.group))], ["rg-procurement-qualification-synthetic-data"]);
  await assert.rejects(promote({ sqlIdentitySplit: "enabled", image, agentVersion: "v", subscriptionId, environments: ["test"], stages: ["data"], runner: azure.runner, clock: azure.clock, record: () => {} }), /release resource group/);
  await assert.rejects(promote({ sqlIdentitySplit: "enabled", image, agentVersion: "v", subscriptionId, environments: ["test"], stages: ["sql"], runner: azure.runner, clock: azure.clock, record: () => {} }), /Stages/);
});

test("each stage migrates the schema, including its replication wait, before the application revision is provisioned", async () => {
  const azure = fakeAzure();
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  });
  assert.equal(result.status, "promoted");
  for (const environment of ["test", "qualification"]) {
    const datastore = azure.calls.findIndex((c) => c.startsWith(dataDeploy(environment, "datastore")));
    const migrate = azure.calls.findIndex((c, i) => i > datastore && /job start --name sql-\d+-migrate /.test(c) && c.includes(`rg-${environment}-data `));
    const application = azure.calls.findIndex((c) => c.startsWith(dataDeploy(environment, "application")));
    const probe = azure.calls.findIndex((c, i) => i > application && /job start --name sql-\d+-probe-runtime /.test(c));
    const regrant = azure.calls.findIndex((c, i) => i > migrate && /job start --name sql-\d+-bootstrap /.test(c) && c.includes(`rg-${environment}-data `));
    assert.ok(migrate < regrant && regrant < application, `${environment}: grants on tables the migration created must precede the application`);
    assert.ok(datastore >= 0 && datastore < migrate && migrate < application && application < probe,
      `${environment}: migration must finish before the application revision is provisioned`);
    // The image is set once per stage; the migration job and the revision are deployed from the same attested digest.
    assert.equal(azure.calls.filter((c) => c === `azd env set PROCUREMENT_IMAGE_REFERENCE ${image} -e ${environment}`).length, 1);
  }
  assert.ok(azure.deployments.every((d) => d.env.PROCUREMENT_IMAGE_REFERENCE === image));
});

for (const [failed, options] of [["storage-bootstrap", { bootstrapStatus: "Failed" }], ["schema-migration", { migrationStatus: "Failed" }], ["schema-migration", { migrationStatus: "Running" }], ["storage-grants", { grantStatus: "Failed" }]]) {
  test(`a ${options.migrationStatus === "Running" ? "timed-out" : "failed"} ${failed} stops the stage before any application revision is provisioned`, async () => {
    const azure = fakeAzure(options);
    const records = [];
    const result = await promote({ sqlIdentitySplit: "enabled",
      image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
      runner: azure.runner, clock: azure.clock, record: (record) => records.push(record), journeyPollAttempts: 3, sleep: async () => {},
    });
    assert.equal(result.status, "stopped");
    assert.equal(result.stopped_at, "test");
    assert.equal(records.at(-1).step, failed);
    assert.deepEqual(azure.deployments.map((d) => d.env.PROCUREMENT_DEPLOYMENT_PHASE), ["datastore"]);
  });
}

test("a provision whose release output is not the attested digest stops the stage", async () => {
  const other = `crsynthetic.azurecr.io/procurement/officer-workspace@sha256:${"c".repeat(64)}`;
  for (const [mismatch, scope, phase] of [[1, "release", undefined], [2, "data", "datastore"], [3, "data", "application"]]) {
    const azure = fakeAzure({ releaseImage: (call) => (call === mismatch ? other : image) });
    const records = [];
    const result = await promote({ sqlIdentitySplit: "enabled",
      image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test"],
      runner: azure.runner, clock: azure.clock, record: (record) => records.push(record),
    });
    assert.equal(result.status, "stopped");
    assert.equal(azure.deployments.length, mismatch - 1);
    assert.deepEqual([records.at(-1).step, records.at(-1).outcome, records.at(-1).details.scope, records.at(-1).details.phase], ["provision", "release-image-mismatch", scope, phase]);
    if (mismatch < 3) assert.ok(!azure.calls.some((c) => c.includes("job start")), "no job runs an unattested image");
    else assert.ok(!azure.calls.some((c) => /job start --name (sql-3-probe|job-)/.test(c)));
  }
});
test("the dry-run plan prints every stage with the migration before the application revision", () => {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL("../../scripts/promote.mjs", import.meta.url)),
    "--image", image, "--agent-version", "DEPLOY-001-AGENT-V1", "--environments", "test,qualification", "--sql-identity-split", "enabled"], { encoding: "utf8" });
  const plan = output.split(/\r?\n/).filter((line) => line.startsWith("[dry-run] "));
  const steps = plan.flatMap((line) => {
    const environment = /(?:-e |<|rg-procurement-)(test|qualification)\b/.exec(line)?.[1];
    if (line.includes("azd provision")) return [`${environment}:release-provision`];
    const phase = /--name procurement-\w+-data-(\w+)/.exec(line)?.[1];
    if (phase) return [`${environment}:data-${phase}`];
    const job = /job start --name <(\w[\w-]*)> --resource-group (\S+)/.exec(line);
    return job ? [`${environment}:${job[1]}${job[2].endsWith("-data") ? "@data" : "@release"}`] : [];
  });
  assert.deepEqual(steps, ["test", "qualification"].flatMap((environment) => [
    `${environment}:release-provision`, `${environment}:data-datastore`, `${environment}:bootstrap-job@data`, `${environment}:migration-job@data`, `${environment}:bootstrap-job@data`,
    `${environment}:data-application`,
    `${environment}:runtime-probe-job@data`, `${environment}:migration-probe-job@data`, `${environment}:journey-job@release`,
  ]));
  assert.match(output, /Dry run only: nothing executed, no evidence recorded/);
});

test("a failed SBOM verification stops promotion before any provisioning", async () => {
  const azure = fakeAzure({ failVerification: { spdx: true } });
  const records = [];
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: (r) => records.push(r),
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stopped_at, "test");
  assert.equal(azure.calls.filter((c) => c.startsWith("azd provision") || c.startsWith("az deployment")).length, 0);
  assert.deepEqual(records.at(-1).outcome, "verification-failed");
});

test("a failed private journey stops promotion to later environments", async () => {
  const azure = fakeAzure({ journeyStatus: "Failed" });
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  });
  assert.equal(result.status, "stopped");
  assert.equal(result.stopped_at, "test");
  assert.deepEqual(azure.calls.filter((c) => c.startsWith("azd provision")), ["azd provision -e test --no-prompt"]);
  assert.equal(azure.deployments.length, 2);
});

test("environments must follow the test, qualification, prod-sim promotion order", async () => {
  const azure = fakeAzure();
  await assert.rejects(promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["qualification", "test"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  }), /order/);
  await assert.rejects(promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["production"],
    runner: azure.runner, clock: azure.clock, record: () => {},
  }), /order/);
  assert.equal(azure.calls.length, 0);
});

test("a failed schema migration stops before either probe or private journey runs", async () => {
  const azure = fakeAzure({ migrationStatus: "Failed" });
  const records = [];
  const result = await promote({ sqlIdentitySplit: "enabled",
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId, environments: ["test", "qualification"],
    runner: azure.runner, clock: azure.clock, record: (record) => records.push(record),
  });
  assert.equal(result.status, "stopped");
  assert.equal(records.at(-1).step, "schema-migration");
  assert.ok(!azure.calls.some((call) => call.includes("job start --name job-") || call.includes("job start --name sql-1-probe")));
});
