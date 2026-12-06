import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { checkLiterals, checkRepository, findLiterals, manifestTokens } from "../../scripts/check-resource-literals.mjs";

const manifests = [
  { environments: { "11111111-2222-3333-4444-555555555555/rg-procurement-demo-synthetic": { suffix: "q1w2e3", secondarySqlSuffix: "" } } },
  { targets: [{ resourceGroup: "rg-procurement-shared-synthetic", parameters: { registryName: "crdemoregistry" } }] },
];
const tokens = manifestTokens(manifests);
const check = (files, allowlist = []) => checkLiterals({ files: Object.keys(files), read: (path) => files[path], tokens, allowlist });

test("a manifest suffix, registry, subscription or service host in deployable code is flagged", () => {
  const kinds = (content) => findLiterals(content, tokens).map((literal) => literal.text);
  assert.deepEqual(kinds('const name = "kv-procurement-q1w2e3";'), ["q1w2e3"]);
  assert.deepEqual(kinds("login: crdemoregistry"), ["crdemoregistry"]);
  assert.deepEqual(kinds("--subscription 11111111-2222-3333-4444-555555555555"), ["11111111-2222-3333-4444-555555555555"]);
  assert.deepEqual(kinds("image: crother.azurecr.io/app"), ["crother.azurecr.io"]);
  assert.deepEqual(kinds("/subscriptions/99999999-0000-0000-0000-000000000000/resourceGroups/x"), ["/subscriptions/99999999-0000-0000-0000-000000000000"]);
  assert.deepEqual(kinds("group: rg-procurement-other-synthetic"), ["rg-procurement-other-synthetic"]);
});

test("names derived from parameters, interpolation and private DNS zones are not literals", () => {
  const content = [
    "var registry = '${registryName}.azurecr.io'",
    "const host = `${account}.services.ai.azure.com`;",
    "name: 'privatelink.vaultcore.azure.net'",
    "zone: 'privatelink.database.windows.net'",
    "name: 'kv-procurement-${take(uniqueString(resourceGroup().id), 4)}'",
    "resourceGroup: `rg-procurement-${environment}-synthetic`",
  ].join("\n");
  assert.deepEqual(findLiterals(content, tokens), []);
});

test("the allowlist pins an exact, justified count per file and only scanned paths are checked", () => {
  const files = { "procurement-system/src/a.ts": 'const a = "q1w2e3";', "procurement-system/tests/a.test.mjs": 'const a = "q1w2e3";' };
  assert.match(check(files).join("\n"), /src\/a\.ts:1: hard-coded manifest name "q1w2e3"/);
  assert.deepEqual(check(files, [{ path: "procurement-system/src/a.ts", count: 1, reason: "kept" }]), []);
  assert.match(check({ ...files, "procurement-system/src/a.ts": 'const a = "q1w2e3", b = "crdemoregistry";' },
    [{ path: "procurement-system/src/a.ts", count: 1, reason: "kept" }]).join("\n"), /2 literals, allowlisted 1/);
  assert.match(check({ "procurement-system/src/a.ts": "" }, [{ path: "procurement-system/src/a.ts", count: 1, reason: "kept" }])[0], /lower the allowlist count/);
  assert.match(check({}, [{ path: "procurement-system/src/gone.ts", count: 1, reason: "kept" }])[0], /not scanned/);
  assert.match(check(files, [{ path: "procurement-system/src/a.ts", count: 1, reason: " " }])[0], /needs a reason/);
});

test("the repository has no hard-coded live resource names outside the manifests and the allowlist", () => {
  assert.deepEqual(checkRepository(fileURLToPath(new URL("../../..", import.meta.url))), []);
});
