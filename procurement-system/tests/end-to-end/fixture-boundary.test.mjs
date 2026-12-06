import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { assertFixtureBoundary, fixtureReferences } from "../../scripts/check-fixture-boundary.mjs";

test("the boundary scans product sources and excludes campaign and test seeds", async () => {
  const root = await mkdtemp(join(tmpdir(), "fixture-boundary-"));
  try {
    for (const directory of ["officer-workspace", "campaign", "test-seeds"]) await mkdir(join(root, directory));
    await writeFile(join(root, "officer-workspace", "example.ts"),
      'const first = "SYN-LIMIT-001"; const second = "officer-case-001"; const third = "CASE-001-SYNTHETIC";\n' +
      'const reporting = "KPI001-OPEN-A"; const evidence = "TRANS002-B-PRIVATE-c602";\n' +
      'const principal = "ops-admin-001"; const platformAdmin = "platform-admin-001"; const protectedCase = "case-t";\n' +
      'const contract = "AWARD-002"; const negotiation = "NEG-001"; const report = "OUTCOME-001";\n' +
      'const controller = "offer-exercise-controller"; const supplier = "Amber Pine"; const gatewayAuditor = "gateway-log-auditor";\n' +
      'const control = process.env.SYNTHETIC_ONLY ?? process.env.SYNTHETIC_ACCESS_KEY;\n');
    await writeFile(join(root, "campaign", "example.ts"), '"SYN-LIMIT-002"');
    await writeFile(join(root, "test-seeds", "example.ts"), '"SYN-LIMIT-003"');
    const actual = fixtureReferences(root);
    assert.deepEqual(actual, { "officer-workspace/example.ts": {
      "AWARD-002": 1, "Amber Pine": 1, "CASE-001-SYNTHETIC": 1, "KPI001-OPEN-A": 1, "NEG-001": 1, "OUTCOME-001": 1, "SYN-LIMIT-001": 1,
      "TRANS002-B-PRIVATE-c602": 1, "case-t": 1, "gateway-log-auditor": 1, "offer-exercise-controller": 1,
      "officer-case-001": 1, "ops-admin-001": 1, "platform-admin-001": 1,
    } });
    assert.throws(() => assertFixtureBoundary(root), /SYN-LIMIT-001/);
    await writeFile(join(root, "officer-workspace", "example.ts"), 'const mode = process.env.SYNTHETIC_ONLY;\n');
    assert.doesNotThrow(() => assertFixtureBoundary(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});
