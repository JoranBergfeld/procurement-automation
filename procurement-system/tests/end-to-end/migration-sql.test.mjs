import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sql from "mssql";
import { bootstrapGrants } from "../../src/storage/bootstrap.ts";
import { migrateDatabase, migrations } from "../../src/storage/migrations.ts";

// Bootstrap's Entra users (WITH SID, TYPE = E) cannot exist on a local server, so the same grants are applied to a
// SQL-login migration user and a loginless runtime user; the migration then runs as that login alone.
const configured = Boolean(process.env.LEDGER_SQL_TEST_SERVER && process.env.LEDGER_SQL_TEST_PASSWORD);
test("the migration identity applies v3 over an existing v2 database with only bootstrap's grants", {
  skip: !configured && "no SQL test server configured",
}, async () => {
  const name = `migration_${Date.now()}`;
  const login = `${name}_migration`;
  const password = `Synthetic!${randomBytes(24).toString("hex")}`;
  const config = (database, user = process.env.LEDGER_SQL_TEST_USER ?? "sa", secret = process.env.LEDGER_SQL_TEST_PASSWORD) => ({
    server: process.env.LEDGER_SQL_TEST_SERVER, port: Number(process.env.LEDGER_SQL_TEST_PORT ?? 1433),
    user, password: secret, database, options: { encrypt: true, trustServerCertificate: true }, pool: { max: 2 },
  });
  const master = await new sql.ConnectionPool(config("master")).connect();
  const pools = [];
  try {
    await master.request().batch(`CREATE DATABASE [${name}]; CREATE LOGIN [${login}] WITH PASSWORD = '${password}';`);
    const admin = await new sql.ConnectionPool(config(name)).connect();
    pools.push(admin);
    const [bootstrap, v1, v2] = migrations;
    await admin.request().batch(bootstrap.sql);
    await admin.request().input("checksum", sql.Char(64), bootstrap.checksum).query(`
      INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
      VALUES (0, @checksum, USER_NAME(), SYSUTCDATETIME(), 'bootstrap');`);
    await admin.request().batch(`CREATE USER procurement_runtime WITHOUT LOGIN;
      CREATE USER procurement_migration FOR LOGIN [${login}];${bootstrapGrants}`);

    const migration = await new sql.ConnectionPool(config(name, login, password)).connect();
    pools.push(migration);
    // The test environment's state: v1 and v2 applied earlier by the same identity.
    for (const earlier of [v1, v2]) {
      await migration.request().batch(earlier.sql);
      await migration.request().input("version", sql.Int, earlier.version).input("checksum", sql.Char(64), earlier.checksum)
        .query(`INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
          VALUES (@version, @checksum, USER_NAME(), SYSUTCDATETIME(), 'earlier')`);
    }

    assert.deepEqual((await migrateDatabase(migration, "image")).applied, [3]);
    assert.deepEqual((await migrateDatabase(migration, "image")).applied, []);
    const policy = await admin.request().query(`SELECT is_enabled, is_schema_bound FROM sys.security_policies
      WHERE object_id = OBJECT_ID('procurement.case_isolation')`);
    assert.deepEqual({ ...policy.recordset[0] }, { is_enabled: true, is_schema_bound: true });
    await admin.request().batch(bootstrapGrants);

    await assert.rejects(migration.request().query("SELECT COUNT(*) FROM procurement.[checkpoint]"), /SELECT permission was denied/);
    await assert.rejects(migration.request().query("SELECT COUNT(*) FROM procurement.case_data_key"), /SELECT permission was denied/);
  } finally {
    for (const pool of pools) await pool.close();
    await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN
      ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END;
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}') DROP LOGIN [${login}];`);
    await master.close();
  }
});
