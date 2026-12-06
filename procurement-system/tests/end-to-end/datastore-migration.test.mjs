import { test } from "node:test";
import assert from "node:assert/strict";
import { planMigrations, migrations } from "../../src/storage/migrations.ts";

test("the SQL migration planner rejects changed or unknown applied schema instead of reapplying", () => {
  const first = planMigrations([]);
  assert.equal(first.length, 8);
  assert.match(first[1].sql, /ALTER TABLE procurement\.\[checkpoint\] ADD format_version/);
  assert.match(first[2].sql, /workspace_change[\s\S]*LEDGER = ON \(APPEND_ONLY = ON\)[\s\S]*workspace_row[\s\S]*LEDGER = ON/);
  assert.match(first[4].sql, /inference_call_journal[\s\S]*LEDGER = ON \(APPEND_ONLY = ON\)/);
  assert.match(first[6].sql, /inference_call_key[\s\S]*secret varbinary\(32\) NULL/);
  assert.doesNotMatch(first[6].sql, /LEDGER = ON/);
  assert.match(first[7].sql, /store_binding binary\(32\)[\s\S]*call_journal_case_isolation/);
  assert.deepEqual(planMigrations(migrations.map(({ version, checksum }) => ({ version, checksum }))), []);
  assert.throws(() => planMigrations([{ version: 1, checksum: "0".repeat(64) }]), /checksum mismatch/i);
  assert.throws(() => planMigrations([{ version: 8, checksum: "0".repeat(64) }]), /unknown migration/i);
});
