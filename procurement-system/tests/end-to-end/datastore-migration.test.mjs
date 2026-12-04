import { test } from "node:test";
import assert from "node:assert/strict";
import { planMigrations, migrations } from "../../src/storage/migrations.ts";

test("the SQL migration planner rejects changed or unknown applied schema instead of reapplying", () => {
  const first = planMigrations([]);
  assert.equal(first.length, 2);
  assert.match(first[1].sql, /ALTER TABLE procurement\.\[checkpoint\] ADD format_version/);
  assert.deepEqual(planMigrations(migrations.map(({ version, checksum }) => ({ version, checksum }))), []);
  assert.throws(() => planMigrations([{ version: 1, checksum: "0".repeat(64) }]), /checksum mismatch/i);
  assert.throws(() => planMigrations([{ version: 2, checksum: "0".repeat(64) }]), /unknown migration/i);
});
