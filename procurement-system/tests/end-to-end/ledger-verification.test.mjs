import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyDatabaseLedger } from "../../src/storage/ledger.ts";

function fakePool({ isLedgerOn = 1, locations = "[]", verificationError } = {}) {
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
            return { recordset: [{ database_name: "procurement", is_ledger_on: isLedgerOn }] };
          }
          if (statement.includes("sys.database_ledger_digest_locations")) {
            return { recordset: [{ digest_locations: locations }] };
          }
          if (statement.includes("sp_verify_database_ledger_from_digest_storage")) {
            if (verificationError) throw verificationError;
            return { recordset: [] };
          }
          throw new Error(`Unexpected SQL: ${statement}`);
        },
      };
    },
  };
}

test("Ledger verification requires a Ledger-enabled database and configured digest storage", async () => {
  const disabled = fakePool({ isLedgerOn: 0 });
  await assert.rejects(verifyDatabaseLedger(disabled, "nvarchar-max"), /Ledger-enabled database/);
  assert.equal(disabled.queries.length, 1);

  const noDigest = fakePool();
  await assert.rejects(verifyDatabaseLedger(noDigest, "nvarchar-max"), /configured external digest storage/);
  assert.equal(noDigest.queries.length, 2);
});

test("Ledger verification uses configured digest locations and returns evidence only after SQL verification", async () => {
  const digestLocations = [{ path: "https://example.invalid/ledger-digests" }];
  const pool = fakePool({ locations: JSON.stringify(digestLocations) });

  const evidence = await verifyDatabaseLedger(pool, "nvarchar-max");

  assert.equal(evidence.source, "azure-sql");
  assert.equal(evidence.check, "sql-ledger-from-configured-digest-storage");
  assert.equal(evidence.status, "verified");
  assert.equal(evidence.database, "procurement");
  assert.deepEqual(evidence.digest_locations, digestLocations);
  assert.match(evidence.observed_at, /^\d{4}-\d\d-\d\dT/);
  assert.equal(pool.queries.length, 3);
  assert.match(pool.queries[2].statement, /sp_verify_database_ledger_from_digest_storage/);
  assert.equal(pool.queries[2].inputs.digest_locations, JSON.stringify(digestLocations));
});

test("Ledger verification propagates SQL verification failures", async () => {
  const pool = fakePool({ locations: '[{"path":"https://example.invalid/ledger-digests"}]', verificationError: new Error("digest mismatch") });
  await assert.rejects(verifyDatabaseLedger(pool, "nvarchar-max"), /digest mismatch/);
});
