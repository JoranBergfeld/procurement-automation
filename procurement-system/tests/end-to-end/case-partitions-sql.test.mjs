import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sql from "mssql";
import { caseKeyShredSchema, caseLedgerSchema } from "../../src/storage/case-ledger-schema.ts";
import { sqlCaseLedgerBackend } from "../../src/storage/azure-sql-case-ledger.ts";
import { caseLedgerRepository, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import { openLocalWorkspace } from "../../src/storage/workspace.ts";
import { initializeWorkspace } from "../../src/storage/initialize.ts";
import { SHARED_CASE_PARTITION, migrateWorkspaceToCaseLedger, seedCasePartition } from "../../src/storage/case-workspaces.ts";
import {
  CASE_PARTITION_STUB, casePartitionId, casePartitionOf, casePartitionedCases, shredCaseAuthorization,
} from "../../src/storage/case-partitions.ts";
import { verifyDatabaseLedger } from "../../src/storage/ledger.ts";

const configured = Boolean(process.env.LEDGER_SQL_TEST_SERVER && process.env.LEDGER_SQL_TEST_PASSWORD);
const EXPIRY = "2026-07-01T00:00:00.000Z";
const SPLIT = "NEED-SPLIT-SYNTHETIC";
const KEPT = "NEED-KEPT-SYNTHETIC";
const CREATED = "NEED-CREATED-SYNTHETIC";

async function legacyImage() {
  const directory = await mkdtemp(join(tmpdir(), "case-split-sql-"));
  try {
    const path = join(directory, "legacy.sqlite");
    const legacy = await openLocalWorkspace(path, initializeWorkspace);
    try {
      await legacy.run((db) => {
        const insert = db.prepare("INSERT INTO cases VALUES (?, ?, 'x', 1, ?)");
        insert.run(SPLIT, "SPLIT-CASE-ONLY-NEED", "2026-01-01T00:00:00.000Z");
        insert.run(KEPT, "KEPT-CASE-NEED", "2026-01-01T00:00:00.000Z");
      });
    } finally { await legacy.close(); }
    return await readFile(path);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

test("on SQL Server, cases split and create into case partitions and released authorization keys are shredded", {
  skip: !configured && "no SQL test server configured",
}, async () => {
  const name = `case_partitions_${Date.now()}`;
  const login = `${name}_retention`;
  const password = `Synthetic!${randomBytes(24).toString("hex")}`;
  const config = (database, user = process.env.LEDGER_SQL_TEST_USER ?? "sa", secret = process.env.LEDGER_SQL_TEST_PASSWORD) => ({
    server: process.env.LEDGER_SQL_TEST_SERVER, port: Number(process.env.LEDGER_SQL_TEST_PORT ?? 1433),
    user, password: secret, database, options: { encrypt: true, trustServerCertificate: true }, pool: { max: 3 },
  });
  const master = await new sql.ConnectionPool(config("master")).connect();
  const pools = [];
  try {
    await master.request().batch(`CREATE DATABASE [${name}]; ALTER DATABASE [${name}] SET ALLOW_SNAPSHOT_ISOLATION ON;
      CREATE LOGIN [${login}] WITH PASSWORD = '${password}';`);
    const admin = await new sql.ConnectionPool(config(name)).connect();
    pools.push(admin);
    await admin.request().batch("EXEC(N'CREATE SCHEMA procurement'); EXEC(N'CREATE SCHEMA procurement_security'); CREATE ROLE procurement_retention;");
    await admin.request().batch(caseLedgerSchema);
    await admin.request().batch(caseKeyShredSchema);
    await admin.request().batch(`CREATE USER [${login}] FOR LOGIN [${login}];
      ALTER ROLE procurement_retention ADD MEMBER [${login}];
      GRANT DELETE ON OBJECT::procurement.case_data_key TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_data_key (expires_at, key_id) TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_key_shred (key_id) TO procurement_retention;`);
    const backend = sqlCaseLedgerBackend(admin);
    const partitions = {
      repository: (id) => caseLedgerRepository(backend, id, id === SHARED_CASE_PARTITION ? undefined : () => EXPIRY),
      shred: (id, rowIds) => backend.requestShred(id, rowIds),
    };
    const restored = async (id, inspect) => {
      const store = await openCaseLedgerWorkspace(partitions.repository(id), () => {});
      try { return await store.run(inspect); } finally { await store.close(); }
    };

    // A legacy split moves only the named case into its partition and leaves a content-free stub in shared.
    const split = await migrateWorkspaceToCaseLedger(await legacyImage(), partitions, "synthetic-legacy", { cases: [SPLIT] });
    assert.equal(split.shared, "seeded");
    assert.equal(split.cases[0].partition_id, casePartitionId(SPLIT));
    assert.equal(split.cases[0].status, "seeded");
    await restored(casePartitionId(SPLIT), (db) => {
      assert.deepEqual(db.prepare("SELECT reference, need FROM cases").all().map((row) => ({ ...row })),
        [{ reference: SPLIT, need: "SPLIT-CASE-ONLY-NEED" }]);
    });
    await restored(SHARED_CASE_PARTITION, (db) => {
      assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get(SPLIT).need, CASE_PARTITION_STUB);
      assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get(KEPT).need, "KEPT-CASE-NEED");
      assert.equal(casePartitionOf(db, SPLIT).routable, true);
    });
    const plaintext = await admin.request().query("SELECT COUNT(*) AS n FROM procurement.case_row WHERE CONVERT(nvarchar(max), ciphertext) LIKE N'%NEED%'");
    assert.equal(plaintext.recordset[0].n, 0);

    // A new case gets its own partition; once released, its shared authorization rows are deleted and their keys shredded.
    await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace, "synthetic-test");
    const shared = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initializeWorkspace);
    try {
      const cases = casePartitionedCases(partitions);
      assert.equal(await shared.run((root) => cases.create(root, CREATED, "officer-case-001")), "created");
      await shared.run((root) => {
        root.prepare("INSERT INTO access_assignments VALUES ('officer-shred', 'org-shred', ?, 'read', 'active', 'synthetic')").run(CREATED);
        root.prepare("INSERT INTO access_assignments VALUES ('officer-kept', 'org-kept', ?, 'read', 'active', 'synthetic')").run(KEPT);
      });
      assert.equal(await shared.run((root) => cases.release(root, CREATED)), true);
      const shredded = await shredCaseAuthorization(shared, partitions, CREATED, null);
      assert.deepEqual(shredded.tables, ["access_assignments"]);
      assert.equal(shredded.rows_deleted, 1);
      assert.equal(shredded.keys_requested, 2);
    } finally { await shared.close(); }
    const pending = await admin.request().input("case", sql.NVarChar(128), SHARED_CASE_PARTITION).query(`
      EXEC sys.sp_set_session_context @key=N'case_id', @value=@case;
      SELECT COUNT(*) AS n FROM procurement.case_key_shred;
      EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL;`);
    assert.equal(pending.recordset[0].n, 2);

    const retention = await new sql.ConnectionPool(config(name, login, password)).connect();
    pools.push(retention);
    // Only the two shredded shared keys are due; nothing in the case partitions has expired yet.
    assert.equal(await sqlCaseLedgerBackend(retention).retain("2026-01-02T00:00:00.000Z"), 2);
    await restored(SHARED_CASE_PARTITION, (db) => {
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM access_assignments WHERE case_id = ?").get(CREATED).n, 0);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM access_assignments WHERE case_id = ?").get(KEPT).n, 1);
      assert.equal(casePartitionOf(db, CREATED).status, "released");
    });
    // Expiry then removes the split case's partition keys without touching shared.
    assert.ok(await sqlCaseLedgerBackend(retention).retain(EXPIRY) > 0);
    await restored(casePartitionId(SPLIT), (db) => assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cases").get().n, 0));
    await restored(SHARED_CASE_PARTITION, (db) => assert.equal(db.prepare("SELECT need FROM cases WHERE reference = ?").get(KEPT).need, "KEPT-CASE-NEED"));
    assert.equal((await verifyDatabaseLedger(admin, sql.NVarChar(sql.MAX), "case")).status, "verified");
  } finally {
    for (const pool of pools) await pool.close();
    await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN
      ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END;
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}') DROP LOGIN [${login}];`);
    await master.close();
  }
});
