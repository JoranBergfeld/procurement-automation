import { test } from "node:test";
import assert from "node:assert/strict";
import { probeDatabaseLedger, verifyDatabaseLedger } from "../../src/storage/ledger.ts";

const LEDGER_TABLES = [
  { name: "workspace_change", ledger_type: "APPEND_ONLY_LEDGER_TABLE" },
  { name: "workspace_row", ledger_type: "UPDATABLE_LEDGER_TABLE" },
];

function fakePool({ isLedgerOn = 0, snapshotIsolation = 1, tables = LEDGER_TABLES, locations = "[]", verificationError } = {}) {
  const queries = [];
  return {
    queries,
    request() {
      const inputs = {};
      return {
        input(name, _type, value) { inputs[name] = value; return this; },
        async query(statement) {
          queries.push({ statement, inputs: { ...inputs } });
          if (statement.includes("sys.databases")) {
            return { recordset: [{ database_name: "procurement", is_ledger_on: isLedgerOn, snapshot_isolation_state: snapshotIsolation }] };
          }
          if (statement.includes("sys.tables")) return { recordset: tables };
          if (statement.includes("sys.database_ledger_digest_locations")) return { recordset: [{ digest_locations: locations }] };
          if (statement.includes("sp_generate_database_ledger_digest")) {
            return { recordset: [{ latest_digest: '{"database_name":"procurement","block_id":4,"hash":"0xAB"}' }] };
          }
          if (statement.includes("sp_verify_database_ledger")) {
            if (verificationError) throw verificationError;
            return { recordset: [{ last_verified_block_id: "4" }] };
          }
          throw new Error(`Unexpected SQL: ${statement}`);
        },
      };
    },
  };
}

test("Ledger verification requires the procurement ledger tables or a Ledger-enabled database", async () => {
  const plain = fakePool({ tables: [{ name: "workspace_change", ledger_type: "NON_LEDGER_TABLE" }] });
  await assert.rejects(verifyDatabaseLedger(plain, "nvarchar-max"), /ledger tables or a Ledger-enabled database/);
  assert.equal(plain.queries.length, 2);
});

test("Without digest storage, ledger tables are verified against a generated digest and marked not independent", async () => {
  const pool = fakePool();
  const evidence = await verifyDatabaseLedger(pool, "nvarchar-max");
  assert.equal(evidence.check, "sql-ledger-against-generated-digest");
  assert.equal(evidence.independent_digest, false);
  assert.equal(evidence.database_ledger, false);
  assert.deepEqual(evidence.ledger_tables, LEDGER_TABLES);
  assert.equal(evidence.last_verified_block_id, "4");
  const verify = pool.queries.find((q) => /sp_verify_database_ledger @digests/.test(q.statement));
  assert.equal(verify.inputs.digests, '[{"database_name":"procurement","block_id":4,"hash":"0xAB"}]');
});

test("Configured digest locations are used and make the verification independent", async () => {
  const digestLocations = [{ path: "https://example.invalid/ledger-digests" }];
  const pool = fakePool({ isLedgerOn: 1, tables: [], locations: JSON.stringify(digestLocations) });
  const evidence = await verifyDatabaseLedger(pool, "nvarchar-max");
  assert.equal(evidence.source, "azure-sql");
  assert.equal(evidence.check, "sql-ledger-from-configured-digest-storage");
  assert.equal(evidence.status, "verified");
  assert.equal(evidence.independent_digest, true);
  assert.deepEqual(evidence.digest_locations, digestLocations);
  assert.match(evidence.observed_at, /^\d{4}-\d\d-\d\dT/);
  const verify = pool.queries.at(-1);
  assert.match(verify.statement, /sp_verify_database_ledger_from_digest_storage/);
  assert.equal(verify.inputs.digest_locations, JSON.stringify(digestLocations));
  assert.ok(!pool.queries.some((q) => q.statement.includes("sp_generate_database_ledger_digest")));
});

test("Ledger verification propagates SQL verification failures", async () => {
  const pool = fakePool({ verificationError: new Error("digest mismatch") });
  await assert.rejects(verifyDatabaseLedger(pool, "nvarchar-max"), /digest mismatch/);
});

test("The promotion probe reports unmigrated and failed ledgers as explicit outcomes instead of throwing", async () => {
  const unmigrated = await probeDatabaseLedger(fakePool({ tables: [] }), "nvarchar-max");
  assert.equal(unmigrated.status, "not-provisioned");
  const failed = await probeDatabaseLedger(fakePool({ verificationError: new Error("digest mismatch") }), "nvarchar-max");
  assert.equal(failed.status, "failed");
  assert.equal(failed.failure, "digest mismatch");
  const noSnapshot = fakePool({ snapshotIsolation: 0 });
  assert.match((await probeDatabaseLedger(noSnapshot, "nvarchar-max")).failure, /ALLOW_SNAPSHOT_ISOLATION ON/);
  assert.ok(!noSnapshot.queries.some((q) => q.statement.includes("sp_verify_database_ledger")));
  const verified = await probeDatabaseLedger(fakePool(), "nvarchar-max");
  assert.equal(verified.status, "verified");
  assert.equal(verified.last_verified_block_id, "4");
});
