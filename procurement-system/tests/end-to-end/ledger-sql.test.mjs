import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Runs against a disposable SQL Server (for example the mssql/server:2022 container) only when one is configured:
// LEDGER_SQL_TEST_SERVER, LEDGER_SQL_TEST_PORT, LEDGER_SQL_TEST_USER and LEDGER_SQL_TEST_PASSWORD. It creates and
// drops its own database. The source-only lane has no mssql package, so it is loaded only when the test runs.
const configured = Boolean(process.env.LEDGER_SQL_TEST_SERVER && process.env.LEDGER_SQL_TEST_PASSWORD);

test("SQL ledger tables carry the workspace: import, replicas, conflicts, verification and export", { skip: !configured && "no SQL test server configured" }, async () => {
  const { default: sql } = await import("mssql");
  const { bootstrapSchema } = await import("../../src/storage/bootstrap.ts");
  const { migrations } = await import("../../src/storage/migrations.ts");
  const { initializeWorkspace } = await import("../../src/storage/initialize.ts");
  const { openLedgerWorkspace } = await import("../../src/storage/ledger-store.ts");
  const ledger = await import("../../src/storage/azure-sql-ledger.ts");
  const { verifyDatabaseLedger } = await import("../../src/storage/ledger.ts");

  const name = `ledger_it_${Date.now()}`;
  const config = (database) => ({
    server: process.env.LEDGER_SQL_TEST_SERVER, port: Number(process.env.LEDGER_SQL_TEST_PORT ?? 1433),
    user: process.env.LEDGER_SQL_TEST_USER ?? "sa", password: process.env.LEDGER_SQL_TEST_PASSWORD, database,
    options: { encrypt: true, trustServerCertificate: true }, pool: { max: 4 },
  });
  const master = await new sql.ConnectionPool(config("master")).connect();
  await master.request().batch(`CREATE DATABASE [${name}]; ALTER DATABASE [${name}] SET ALLOW_SNAPSHOT_ISOLATION ON;`);
  const pools = [];
  const connect = async () => { const pool = await new sql.ConnectionPool(config(name)).connect(); pools.push(pool); return pool; };
  try {
    const admin = await connect();
    await admin.request().batch(bootstrapSchema);
    await admin.request().batch("EXEC(N'CREATE SCHEMA procurement_security')");
    const directory = await mkdtemp(join(tmpdir(), "ledger-it-"));
    const seed = new DatabaseSync(join(directory, "seed.sqlite"));
    initializeWorkspace(seed);
    seed.exec("INSERT INTO cases VALUES ('CASE-BEFORE-CUTOVER', 'Imported', 'officer', 1, '2026-01-01T00:00:00Z')");
    seed.close();
    const bytes = await readFile(join(directory, "seed.sqlite"));
    await rm(directory, { recursive: true, force: true });
    await admin.request().input("payload", sql.VarBinary(sql.MAX), bytes)
      .input("sha256", sql.Char(64), createHash("sha256").update(bytes).digest("hex"))
      .query("INSERT INTO procurement.[checkpoint] (id, version, payload, sha256, updated_at) VALUES (1, 7, @payload, @sha256, SYSUTCDATETIME())");
    // The migrate job applies every later change in one serializable transaction; ledger DDL must succeed inside it.
    const migrate = new sql.Transaction(admin);
    await migrate.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    for (const migration of migrations.filter((m) => m.version > 0)) await new sql.Request(migrate).batch(migration.sql);
    await migrate.commit();

    await assert.rejects(ledger.sqlLedgerRepository(admin).read(0), /not the system of record/);
    const imported = await ledger.importCheckpointToLedger(admin);
    assert.equal(imported.imported, true);
    assert.equal(imported.checkpoint_version, 7);
    assert.equal((await ledger.importCheckpointToLedger(admin)).already_ledger, true);
    assert.equal(await ledger.storeAuthority(admin), ledger.LEDGER_AUTHORITATIVE);

    const a = await openLedgerWorkspace(ledger.sqlLedgerRepository(await connect()), initializeWorkspace);
    const b = await openLedgerWorkspace(ledger.sqlLedgerRepository(await connect()), initializeWorkspace);
    try {
      assert.equal(await b.run((db) => db.prepare("SELECT need FROM cases WHERE reference = 'CASE-BEFORE-CUTOVER'").get().need), "Imported");
      await a.run((db) => db.exec("INSERT INTO cases VALUES ('CASE-AFTER-CUTOVER', 'Ledger', 'officer', 1, '2026-02-01T00:00:00Z')"));
      assert.equal(await b.run((db) => db.prepare("SELECT need FROM cases WHERE reference = 'CASE-AFTER-CUTOVER'").get().need), "Ledger");
      const raced = await Promise.allSettled([
        a.run((db) => db.exec("UPDATE cases SET need = 'from-a' WHERE reference = 'CASE-AFTER-CUTOVER'")),
        b.run((db) => db.exec("UPDATE cases SET need = 'from-b' WHERE reference = 'CASE-AFTER-CUTOVER'")),
      ]);
      const rejected = raced.filter((r) => r.status === "rejected");
      assert.ok(rejected.length <= 1);
      for (const r of rejected) assert.match(r.reason.message, /Checkpoint conflict/);
      const [seenA, seenB] = await Promise.all([a, b].map((store) =>
        store.run((db) => db.prepare("SELECT need FROM cases WHERE reference = 'CASE-AFTER-CUTOVER'").get().need)));
      assert.equal(seenA, seenB, "replicas converge after a race");
    } finally {
      await a.close();
      await b.close();
    }

    const chain = await ledger.verifyLedgerChain(admin);
    assert.equal(chain.verified, true);
    assert.ok(chain.changes >= 3);
    const verified = await verifyDatabaseLedger(admin, sql.NVarChar(sql.MAX));
    assert.equal(verified.check, "sql-ledger-against-generated-digest");
    assert.equal(verified.independent_digest, false);
    await assert.rejects(admin.request().query("UPDATE procurement.workspace_change SET row_count = 0"), /append only/i);

    const exported = await ledger.exportLedgerToCheckpoint(admin);
    assert.equal(exported.checkpoint_version, 8);
    assert.equal(await ledger.storeAuthority(admin), ledger.CHECKPOINT_AUTHORITATIVE);
    await assert.rejects(ledger.sqlLedgerRepository(admin).append({
      sequence: chain.changes + 1, previousSha256: "0".repeat(64), sha256: "1".repeat(64), rowsSha256: "2".repeat(64),
      rows: [], schema: null, sequences: "[]", source: null,
    }), /not the system of record/);
    const checkpoint = (await admin.request().query("SELECT payload FROM procurement.[checkpoint] WHERE id = 1")).recordset[0].payload;
    const restoredDirectory = await mkdtemp(join(tmpdir(), "ledger-it-"));
    try {
      const { writeFile } = await import("node:fs/promises");
      await writeFile(join(restoredDirectory, "restored.sqlite"), checkpoint);
      const restored = new DatabaseSync(join(restoredDirectory, "restored.sqlite"));
      assert.equal(restored.prepare("SELECT COUNT(*) AS n FROM cases WHERE reference LIKE 'CASE-%-CUTOVER'").get().n, 2);
      restored.close();
    } finally {
      await rm(restoredDirectory, { recursive: true, force: true });
    }
  } finally {
    for (const pool of pools) await pool.close();
    await master.request().batch(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}];`);
    await master.close();
  }
});
