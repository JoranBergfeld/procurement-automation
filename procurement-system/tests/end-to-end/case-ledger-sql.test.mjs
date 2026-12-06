import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import sql from "mssql";
import { caseKeyShredSchema, caseLedgerSchema } from "../../src/storage/case-ledger-schema.ts";
import { sqlCaseLedgerBackend, sqlExpiredKeyCount, sqlHeldKeyCount, sqlReplicaState, sqlShreddedKeyIds } from "../../src/storage/azure-sql-case-ledger.ts";
import { caseLedgerRepository, openCaseLedgerWorkspace } from "../../src/storage/case-ledger.ts";
import { ledgerRowIdsWhere, snapshotChange } from "../../src/storage/ledger-store.ts";
import { verifyDatabaseLedger } from "../../src/storage/ledger.ts";

const configured = Boolean(process.env.LEDGER_SQL_TEST_SERVER && process.env.LEDGER_SQL_TEST_PASSWORD);
test("SQL case ledger encrypts, denies unscoped/cross-case queries and shreds without breaking Ledger", {
  skip: !configured && "no SQL test server configured",
}, async () => {
  const name = `case_ledger_${Date.now()}`;
  const config = (database) => ({
    server: process.env.LEDGER_SQL_TEST_SERVER, port: Number(process.env.LEDGER_SQL_TEST_PORT ?? 1433),
    user: process.env.LEDGER_SQL_TEST_USER ?? "sa", password: process.env.LEDGER_SQL_TEST_PASSWORD, database,
    options: { encrypt: true, trustServerCertificate: true }, pool: { max: 3 },
  });
  const master = await new sql.ConnectionPool(config("master")).connect();
  const pools = [];
  const login = `${name}_retention`;
  const password = `Synthetic!${randomBytes(24).toString("hex")}`;
  try {
    await master.request().batch(`CREATE DATABASE [${name}]; ALTER DATABASE [${name}] SET ALLOW_SNAPSHOT_ISOLATION ON;
      CREATE LOGIN [${login}] WITH PASSWORD = '${password}';`);
    const admin = await new sql.ConnectionPool(config(name)).connect();
    pools.push(admin);
    await admin.request().batch("EXEC(N'CREATE SCHEMA procurement'); EXEC(N'CREATE SCHEMA procurement_security'); CREATE ROLE procurement_retention;");
    await admin.request().batch(caseLedgerSchema);
    await admin.request().batch(caseKeyShredSchema);
    await admin.request().batch(`CREATE USER case_runtime WITHOUT LOGIN;
      GRANT SELECT, INSERT, UPDATE ON SCHEMA::procurement TO case_runtime;
      DENY DELETE ON OBJECT::procurement.case_data_key TO case_runtime;
      DENY UPDATE, DELETE ON OBJECT::procurement.case_key_shred TO case_runtime;
      CREATE USER [${login}] FOR LOGIN [${login}];
      ALTER ROLE procurement_retention ADD MEMBER [${login}];
      GRANT DELETE ON OBJECT::procurement.case_data_key TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_data_key (expires_at, key_id) TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_key_shred (key_id) TO procurement_retention;`);
    const backend = sqlCaseLedgerBackend(admin);
    const seed = async (caseId, label, expiry) => {
      const db = new DatabaseSync(":memory:");
      try {
        db.exec("CREATE TABLE cases (reference TEXT PRIMARY KEY, need TEXT)");
        db.prepare("INSERT INTO cases VALUES (?, ?)").run(caseId, label);
        await caseLedgerRepository(backend, caseId, () => expiry).append(snapshotChange(db, null));
      } finally { db.close(); }
    };
    await seed("CASE-A", "SYNTHETIC-SECRET-A", "2026-07-01T00:00:00.000Z");
    await seed("CASE-B", "SYNTHETIC-SECRET-B", null);
    await seed("CASE-C", "SYNTHETIC-SECRET-C", null);
    assert.equal((await admin.request().query("SELECT COUNT(*) AS n FROM procurement.case_row")).recordset[0].n, 0);
    const scoped = await admin.request().query(`EXECUTE AS USER = 'case_runtime';
      EXEC sys.sp_set_session_context @key=N'case_id', @value=N'CASE-A';
      SELECT COUNT(*) AS n FROM procurement.case_row WHERE case_id=N'CASE-B';
      SELECT ciphertext FROM procurement.case_row;
      EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL; REVERT;`);
    assert.equal(scoped.recordsets[0][0].n, 0);
    assert.equal(JSON.stringify(scoped.recordsets[1]).includes("SYNTHETIC-SECRET"), false);
    await assert.rejects(admin.request().query(`EXECUTE AS USER = 'case_runtime';
      BEGIN TRY
        EXEC sys.sp_set_session_context @key=N'case_id', @value=N'CASE-A';
        INSERT INTO procurement.case_data_key (case_id,key_id,record_type,row_id,secret,expires_at)
          VALUES (N'CASE-B',NEWID(),N'cases',REPLICATE('0',64),CRYPT_GEN_RANDOM(32),NULL);
      END TRY BEGIN CATCH EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL; REVERT; THROW; END CATCH;
      EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL; REVERT;`), /security policy|conflict/i);
    const a = await openCaseLedgerWorkspace(caseLedgerRepository(backend, "CASE-A", () => "2026-07-01T00:00:00.000Z"));
    const b = await openCaseLedgerWorkspace(caseLedgerRepository(backend, "CASE-B"));
    try {
      assert.equal(await a.run((db) => db.prepare("SELECT need FROM cases WHERE reference='CASE-B'").get()), undefined);
      assert.equal(await b.run((db) => db.prepare("SELECT need FROM cases").get().need), "SYNTHETIC-SECRET-B");
      await a.run((db) => db.exec("UPDATE cases SET need='SYNTHETIC-SECRET-A-REVISED'"));
      await assert.rejects(seed("CASE-A", "REJECTED-REPLAY", null), /Checkpoint conflict/);
      assert.equal(await a.run((db) => db.prepare("SELECT need FROM cases").get().need), "SYNTHETIC-SECRET-A-REVISED");
      const history = await admin.request().query(`EXEC sys.sp_set_session_context @key=N'case_id', @value=N'CASE-A';
        SELECT ciphertext FROM procurement.case_row_history;
        SELECT COUNT(*) AS n FROM procurement.case_row_history WHERE case_id=N'CASE-B';
        EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL;`);
      assert.equal(history.recordsets[0].length, 1);
      assert.equal(JSON.stringify(history.recordsets[0]).includes("SYNTHETIC-SECRET"), false);
      assert.equal(history.recordsets[1][0].n, 0);
      // A shred request names a non-expiring case's keys; the runtime cannot request another case's or withdraw one.
      const c = await openCaseLedgerWorkspace(caseLedgerRepository(backend, "CASE-C"));
      try {
        const rowIds = await c.run((db) => ledgerRowIdsWhere(db, "cases", "reference = ?", "CASE-C"));
        assert.equal(await backend.requestShred("CASE-C", rowIds), 1);
        assert.equal(await backend.requestShred("CASE-C", rowIds), 1);
        await assert.rejects(backend.requestShred("CASE-C", ["not-a-row"]), /Invalid ledger row id/);
      } finally { await c.close(); }
      await assert.rejects(admin.request().query(`EXECUTE AS USER = 'case_runtime';
        BEGIN TRY
          EXEC sys.sp_set_session_context @key=N'case_id', @value=N'CASE-A';
          INSERT INTO procurement.case_key_shred (case_id,key_id) VALUES (N'CASE-B',NEWID());
        END TRY BEGIN CATCH EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL; REVERT; THROW; END CATCH;
        EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL; REVERT;`), /security policy|conflict/i);
      await assert.rejects(admin.request().query(`EXECUTE AS USER = 'case_runtime';
        BEGIN TRY DELETE FROM procurement.case_key_shred;
        END TRY BEGIN CATCH REVERT; THROW; END CATCH; REVERT;`), /DELETE permission was denied/);
      const retentionPool = await new sql.ConnectionPool({ ...config(name), user: login, password }).connect();
      pools.push(retentionPool);
      await assert.rejects(retentionPool.request().query("SELECT secret FROM procurement.case_data_key"), /SELECT permission was denied/);
      await assert.rejects(retentionPool.request().query("SELECT case_id FROM procurement.case_key_shred"), /SELECT permission was denied/);
      assert.equal(await sqlExpiredKeyCount(retentionPool, "2026-07-01T00:00:00.000Z"), 3);
      const ids = async () => (await retentionPool.request().query("SELECT CONVERT(char(36), key_id) AS id FROM procurement.case_data_key"))
        .recordset.map((row) => row.id.toLowerCase());
      const before = await ids();
      assert.equal(await sqlHeldKeyCount(retentionPool, before), before.length);
      assert.deepEqual(await sqlShreddedKeyIds(retentionPool), [], "a key whose shred is only requested is not yet shredded");
      const gone = await sqlCaseLedgerBackend(retentionPool).retainKeyIds("2026-07-01T00:00:00.000Z");
      assert.equal(gone.length, 3);
      assert.deepEqual(gone.filter((id) => !before.includes(id)), [], "the deleted ids are the keys that existed");
      assert.equal(await sqlHeldKeyCount(retentionPool, gone), 0);
      assert.equal(await sqlHeldKeyCount(retentionPool, before), before.length - 3, "keys not due are still held");
      await assert.rejects(sqlHeldKeyCount(retentionPool, ["not-a-key"]), /Invalid case key id/);
      await assert.rejects(sqlHeldKeyCount(admin, gone), /dedicated retention role/);
      // The durable anchor a later run confirms against, even when it deletes nothing itself.
      const shreddedIds = await sqlShreddedKeyIds(retentionPool);
      assert.equal(shreddedIds.length, 1);
      assert.ok(gone.includes(shreddedIds[0]), "the shredded key is one the run deleted");
      await assert.rejects(sqlShreddedKeyIds(admin), /dedicated retention role/);
      assert.equal((await sqlReplicaState(retentionPool)).updateability, "READ_WRITE");
      const shredded = await openCaseLedgerWorkspace(caseLedgerRepository(backend, "CASE-C"));
      try { assert.equal(await shredded.run((db) => db.prepare("SELECT COUNT(*) AS n FROM cases").get().n), 0); }
      finally { await shredded.close(); }
      assert.equal(await sqlExpiredKeyCount(retentionPool, "2026-07-01T00:00:00.000Z"), 0);
      await assert.rejects(sqlExpiredKeyCount(admin, "2026-07-01T00:00:00.000Z"), /dedicated retention role/);
      assert.equal(await a.run((db) => db.prepare("SELECT COUNT(*) AS n FROM cases").get().n), 0);
      assert.equal(await b.run((db) => db.prepare("SELECT need FROM cases").get().need), "SYNTHETIC-SECRET-B");
      const verified = await verifyDatabaseLedger(admin, sql.NVarChar(sql.MAX), "case");
      assert.equal(verified.status, "verified");
      assert.equal(verified.independent_digest, false);
    } finally { await a.close(); await b.close(); }
  } finally {
    for (const pool of pools) await pool.close();
    await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN
      ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END;
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}') DROP LOGIN [${login}];`);
    await master.close();
  }
});
