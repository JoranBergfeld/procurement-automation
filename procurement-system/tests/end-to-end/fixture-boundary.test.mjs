import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { baselineIncreases, compareReferences, fixtureReferences } from "../../scripts/check-fixture-boundary.mjs";

test("the boundary scans product sources and excludes campaign and test seeds", async () => {
  const root = await mkdtemp(join(tmpdir(), "fixture-boundary-"));
  try {
    for (const directory of ["officer-workspace", "campaign", "test-seeds"]) await mkdir(join(root, directory));
    await writeFile(join(root, "officer-workspace", "example.ts"),
      'const first = "SYN-LIMIT-001"; const second = "officer-case-001"; const third = "CASE-001-SYNTHETIC";\n' +
      'const control = process.env.SYNTHETIC_ONLY ?? process.env.SYNTHETIC_ACCESS_KEY;\n');
    await writeFile(join(root, "campaign", "example.ts"), '"SYN-LIMIT-002"');
    await writeFile(join(root, "test-seeds", "example.ts"), '"SYN-LIMIT-003"');
    const actual = fixtureReferences(root);
    assert.deepEqual(actual, { "officer-workspace/example.ts": {
      "CASE-001-SYNTHETIC": 1, "officer-case-001": 1, "SYN-LIMIT-001": 1,
    } });
    assert.deepEqual(compareReferences(actual, actual), []);
    assert.deepEqual(compareReferences(actual, {}), [
      { path: "officer-workspace/example.ts", fixture: "CASE-001-SYNTHETIC", found: 1, allowed: 0 },
      { path: "officer-workspace/example.ts", fixture: "officer-case-001", found: 1, allowed: 0 },
      { path: "officer-workspace/example.ts", fixture: "SYN-LIMIT-001", found: 1, allowed: 0 },
    ]);
    assert.equal(compareReferences({}, actual).length, 3, "removed references must also leave the baseline");
    assert.equal(baselineIncreases(actual, {}).length, 3, "new exceptions cannot be added to the baseline");
    assert.deepEqual(baselineIncreases({}, actual), [], "removing exceptions is permitted");
  } finally { await rm(root, { recursive: true, force: true }); }
});
