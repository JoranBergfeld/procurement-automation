import { test } from "node:test";
import assert from "node:assert/strict";
import { collectEnvironment } from "../../src/deployment/collector.ts";

const SUB = "00000000-0000-0000-0000-000000000001";
const IMAGE = "cr.azurecr.io/procurement/officer-workspace@sha256:" + "b".repeat(64);

function fakeAzure() {
  const calls = [];
  const responses = {
    "containerapp list": [
      { name: "ca-procurement-q-pri", location: "Sweden Central", tags: { "procurement-region-role": "primary" },
        properties: { template: { containers: [{ env: [{ name: "SYNTHETIC_ONLY", value: "true" }, { name: "SYNTHETIC_ACCESS_KEY", secretRef: "synthetic-access-key" }] }] } } },
      { name: "ca-procurement-q-sby", location: "West Europe", tags: { "procurement-region-role": "warm-standby" },
        properties: { template: { containers: [{ env: [{ name: "SYNTHETIC_ONLY", value: "true" }] }] } } },
    ],
    "containerapp revision": [{ name: "rev-1", properties: { template: { containers: [{ image: IMAGE }] }, createdTime: "2026-01-01T00:00:00Z", active: true } }],
    "keyvault list": [{ id: "/vaults/kv-pri", location: "swedencentral" }, { id: "/vaults/kv-sby", location: "westeurope" }],
    "identity list": [
      { name: "id-procurement-q-runtime", principalId: "p-runtime" },
      { name: "id-procurement-q-migration", principalId: "p-migration" },
      { name: "id-procurement-q-deployment", principalId: "p-deploy" },
    ],
    "identity federated-credential": [{ subject: "repo:JoranBergfeld/procurement-automation:environment:qualification" }],
  };
  const runner = async (command, args) => {
    calls.push([command, ...args]);
    const key = args.slice(0, 2).join(" ");
    return { exitCode: 0, stdout: JSON.stringify(responses[key] ?? []), stderr: "" };
  };
  return { calls, runner };
}

test("the collector reads ARM state read-only with an explicit subscription and builds an observer snapshot", async () => {
  const { calls, runner } = fakeAzure();
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "qualification" });

  for (const call of calls) {
    assert.equal(call[0], "az");
    assert.ok(call.some((a) => a === "list" || a === "show"), `non read-only call: ${call.join(" ")}`);
    assert.equal(call[call.indexOf("--subscription") + 1], SUB);
    assert.equal(call[call.indexOf("--resource-group") + 1], "rg-procurement-qualification-synthetic");
  }
  assert.equal(observed.complete, true);
  assert.deepEqual(observed.regions.map((r) => [r.location, r.role]), [["swedencentral", "primary"], ["westeurope", "warm-standby"]]);
  assert.deepEqual(observed.regions[0].revisions, [{ name: "rev-1", image: IMAGE, created: "2026-01-01T00:00:00Z", active: true }]);
  assert.deepEqual(observed.regions[0].runtime_env, { SYNTHETIC_ONLY: "true", SYNTHETIC_ACCESS_KEY: undefined });
  assert.deepEqual(observed.regions[1].vaults, [{ id: "/vaults/kv-sby" }]);
  assert.deepEqual(observed.federated_subjects, ["repo:JoranBergfeld/procurement-automation:environment:qualification"]);
  assert.deepEqual(observed.runtime_principal_ids, ["p-runtime"]);
  assert.deepEqual(observed.migration_principal_ids, ["p-migration"]);
});

test("a failed read marks the environment incomplete instead of inventing absence", async () => {
  const runner = async () => ({ exitCode: 3, stdout: "", stderr: "ResourceGroupNotFound" });
  const observed = await collectEnvironment({ runner, subscriptionId: SUB, environment: "test" });
  assert.equal(observed.complete, false);
  assert.match(observed.error, /ResourceGroupNotFound/);
});
