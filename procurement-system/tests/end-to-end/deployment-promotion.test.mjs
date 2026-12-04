import { test } from "node:test";
import assert from "node:assert/strict";
import { parseImageReference, promote } from "../../src/deployment/promotion.ts";

const digest = "sha256:" + "a".repeat(64);
const image = `crsynthetic.azurecr.io/procurement/officer-workspace@${digest}`;
const subscriptionId = "00000000-0000-0000-0000-000000000000";

function fakeAzure({ failVerification = {}, journeyStatus = "Succeeded" } = {}) {
  const calls = [];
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
      return { exitCode: 0, stdout: JSON.stringify({ AZURE_RESOURCE_GROUP: `rg-${args[args.indexOf("-e") + 1]}`, JOURNEY_JOB_NAME: `job-${current}` }), stderr: "" };
    }
    if (command === "az" && args.includes("start")) return { exitCode: 0, stdout: JSON.stringify({ name: "exec-1" }), stderr: "" };
    if (command === "az" && args.includes("execution")) return { exitCode: 0, stdout: JSON.stringify({ properties: { status: journeyStatus } }), stderr: "" };
    void env;
    return { exitCode: 0, stdout: "", stderr: "" };
  };
  const clock = () => new Date(Date.UTC(2026, 11, 4, 12, 0, tick++)).toISOString();
  return { calls, runner, clock };
}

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
  const result = await promote({
    image, agentVersion: "DEPLOY-001-AGENT-V1", subscriptionId,
    environments: ["test", "qualification", "prod-sim"],
    runner: azure.runner, clock: azure.clock, record: (r) => records.push(r),
  });

  assert.equal(result.status, "promoted");
  const provisions = azure.calls.filter((c) => c.startsWith("azd provision")).map((c) => c.split(" ")[3]);
  assert.deepEqual(provisions, ["test", "qualification", "prod-sim"]);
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
  assert.deepEqual(records.map((r) => [r.environment, r.step, r.outcome]), [
    ["test", "attestation-verification", "verified"], ["test", "provision", "succeeded"], ["test", "private-journey", "Succeeded"],
    ["qualification", "attestation-verification", "verified"], ["qualification", "provision", "succeeded"], ["qualification", "private-journey", "Succeeded"],
    ["prod-sim", "attestation-verification", "verified"], ["prod-sim", "provision", "succeeded"], ["prod-sim", "private-journey", "Succeeded"],
  ]);
  assert.ok(records.every((r) => r.image === image && r.recorded_by === "promotion-pipeline"));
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
  assert.deepEqual(azure.calls.filter((c) => c.startsWith("azd provision")), ["azd provision -e test --no-prompt"]);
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
