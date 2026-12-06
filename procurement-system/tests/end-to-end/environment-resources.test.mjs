import { test } from "node:test";
import assert from "node:assert/strict";
import { environmentAdoption, environmentResourceGroup } from "../../scripts/environment-resources.mjs";

const subscription = "fa68ebb3-c4c4-4b3f-8c91-cbef4c119d77";
test("unset owner configuration resolves existing groups through the adoption inventory", () => {
  for (const environment of ["test", "qualification", "prod-sim"]) {
    assert.equal(environmentResourceGroup(environment, subscription), `rg-procurement-${environment}-synthetic`);
  }
});

test("a fresh subscription requires an explicit group and never adopts existing suffixes", () => {
  assert.equal(environmentAdoption("test", "another-subscription"), undefined);
  assert.throws(() => environmentResourceGroup("test", "another-subscription"), /explicit synthetic resource group/);
  assert.equal(environmentResourceGroup("test", "another-subscription", "rg-procurement-test-ab12"), "rg-procurement-test-ab12");
  assert.throws(() => environmentResourceGroup("test", subscription, "rg-production"), /fresh resource group/);
});
