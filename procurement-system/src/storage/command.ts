import sql from "mssql";
import { connectSql, connectCheckpointRepository, geoPartners } from "./azure-sql.ts";
import type { CheckpointRepository } from "./checkpoint.ts";
import { createHash } from "node:crypto";
import { bootstrapDatabase } from "./bootstrap.ts";
import { migrateDatabase, migrationStatement, type MigrationReplication } from "./migrations.ts";
import { verifyDatabaseLedger } from "./ledger.ts";
import { openCheckpointWorkspace } from "./checkpoint.ts";
import { rollbackSqlTransaction } from "./transaction.ts";

// Commits the unchanged checkpoint as the calling identity and asks the geo-secondary to confirm that exact commit.
// It reports rather than throws: a missing secondary or a failed fence is evidence, not a crashed probe.
async function probeSecondaryFence(env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  let repository: CheckpointRepository | undefined;
  try {
    if (geoPartners(env).length === 0) return { mode: "single-region-primary-commit", confirmed: null, reason: "no-geo-secondary-configured" };
    repository = await connectCheckpointRepository(env);
    for (let attempt = 1; ; attempt++) {
      const checkpoint = await repository.load();
      try {
        const committed = await repository.compareExchange(checkpoint.version, checkpoint.bytes);
        const confirmation = await repository.confirmOnSecondary!({
          version: checkpoint.version + 1, sha256: createHash("sha256").update(checkpoint.bytes).digest("hex"),
          committedAt: committed?.committedAt ?? new Date().toISOString(),
        }, Number(env.OFFER_CONFIRMATION_TIMEOUT_MS ?? 30_000));
        return { mode: "geo-secondary", ...confirmation };
      } catch (error) {
        if (attempt >= 3 || !(error instanceof sql.RequestError && error.number === 51001)) throw error;
      }
    }
  } catch (error) {
    return { mode: "geo-secondary", confirmed: false, failure: `fence-probe-error: ${(error as Error).message.slice(0, 200)}` };
  } finally {
    await repository?.close();
  }
}

const pool = await connectSql(process.env);
try {
  const mode = process.argv[2];
  if (mode === "bootstrap") {
    if (process.env.ALLOW_SQL_BOOTSTRAP !== "true") throw new Error("Explicit ALLOW_SQL_BOOTSTRAP is required");
    console.log(JSON.stringify(await bootstrapDatabase(pool, process.env.RUNTIME_CLIENT_ID ?? "", process.env.MIGRATION_CLIENT_ID ?? "", process.env.RELEASE_IMAGE ?? "")));
  } else if (mode === "migrate") {
    const image = process.env.RELEASE_IMAGE ?? "";
    const result = await migrateDatabase(pool, image);
    let replication: MigrationReplication = { mode: "single-region" };
    if (process.env.AZURE_SQL_SECONDARY_SERVER) {
      const request = pool.request()
        .input("server", sql.NVarChar(128), process.env.AZURE_SQL_SECONDARY_SERVER)
        .input("database", sql.NVarChar(128), process.env.AZURE_SQL_DATABASE);
      await request.query(`DECLARE @result int;
        EXEC @result = sys.sp_wait_for_database_copy_sync @target_server = @server, @target_database = @database;
        IF @result <> 0 THROW 51004, 'Schema replication fence failed', 1;`);
      const confirmed = await pool.request().query<{ confirmed_at: Date }>(`DECLARE @at datetime2 = SYSUTCDATETIME();
        UPDATE procurement.schema_migrations SET replication_confirmed_at = @at WHERE replication_confirmed_at IS NULL;
        SELECT @at AS confirmed_at;`);
      replication = { mode: "geo-secondary", secondary_server: process.env.AZURE_SQL_SECONDARY_SERVER,
        confirmed_at: new Date(confirmed.recordset[0].confirmed_at).toISOString() };
    }
    console.log(JSON.stringify(migrationStatement({ image, applied: result.applied, replication, completedAt: new Date().toISOString() })));
  } else if (mode === "probe") {
    const permissions = await pool.request().query(`SELECT
      CONVERT(varchar(36), CONVERT(uniqueidentifier, sid)) AS client_id,
      USER_NAME() AS database_user,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CREATE TABLE') AS create_table,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'CONTROL') AS control_database,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'ALTER ANY SCHEMA') AS alter_any_schema,
      HAS_PERMS_BY_NAME('procurement', 'SCHEMA', 'ALTER') AS alter_schema,
      HAS_PERMS_BY_NAME('procurement.checkpoint', 'OBJECT', 'SELECT') AS read_checkpoint,
      HAS_PERMS_BY_NAME('procurement.checkpoint', 'OBJECT', 'UPDATE') AS update_checkpoint
      FROM sys.database_principals WHERE name = USER_NAME()`);
    const result: Record<string, unknown> = {
      source: "azure-sql", observed_at: new Date().toISOString(), database: process.env.AZURE_SQL_DATABASE,
      store: "whole-sqlite-checkpoint-in-one-azure-sql-row", permissions: permissions.recordset[0],
      offer_secondary_confirmation: null,
    };
    if (permissions.recordset[0]?.database_user === "procurement_runtime") {
      const transaction = new sql.Transaction(pool);
      await transaction.begin();
      try {
        await new sql.Request(transaction).query("CREATE TABLE procurement.runtime_ddl_probe (id int)");
        result.runtime_create_table_rejected = false;
      } catch (error) {
        if (!(error instanceof sql.RequestError && (error.number === 229 || error.number === 262))) throw error;
        result.runtime_create_table_rejected = true;
      } finally { await rollbackSqlTransaction(transaction); }
      // Only the runtime identity acknowledges offers, so only it probes the offer fence.
      result.offer_secondary_confirmation = await probeSecondaryFence(process.env);
    }
    if (permissions.recordset[0]?.database_user === "procurement_migration") {
      result.migrations = (await pool.request().query("SELECT version, checksum, applied_by, applied_at, image, replication_confirmed_at FROM procurement.schema_migrations ORDER BY version")).recordset;
    }
    console.log(JSON.stringify(result));
  } else if (mode === "verify-ledger") {
    console.log(JSON.stringify(await verifyDatabaseLedger(pool, sql.NVarChar(sql.MAX))));
  } else if (mode === "verify-cas") {
    const repository = await connectCheckpointRepository(process.env);
    try {
      const checkpoint = await repository.load();
      const outcomes = await Promise.allSettled([
        repository.compareExchange(checkpoint.version, checkpoint.bytes),
        repository.compareExchange(checkpoint.version, checkpoint.bytes),
      ]);
      const committed = outcomes.filter((outcome) => outcome.status === "fulfilled").length;
      const conflicts = outcomes.filter((outcome) => outcome.status === "rejected" &&
        outcome.reason instanceof sql.RequestError && outcome.reason.number === 51001).length;
      if (committed !== 1 || conflicts !== 1) throw new Error("SQL CAS did not commit exactly one concurrent writer and reject its stale peer");
      console.log(JSON.stringify({ source: "azure-sql", concurrent_writers: 2, committed, stale_rejected: conflicts }));
    } finally { await repository.close(); }
  } else if (mode === "verify-offer-fence") {
    const fence = await probeSecondaryFence(process.env);
    console.log(JSON.stringify({ source: "azure-sql", check: "offer-secondary-fence", observed_at: new Date().toISOString(), ...fence }));
    if (fence.confirmed !== true) process.exitCode = 1;
  } else if (mode === "verify-persistence") {
    const store = await openCheckpointWorkspace(await connectCheckpointRepository(process.env));
    try {
      const reference = process.env.PERSISTENCE_PROBE_REFERENCE;
      if (!reference || !/^DATASTORE-PROBE-[A-Za-z0-9-]+$/.test(reference)) throw new Error("Unique PERSISTENCE_PROBE_REFERENCE is required");
      const before = await store.run((db) => Boolean(db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)));
      if (!before) await store.run((db) => {
        db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "Synthetic durability probe", "synthetic-store-observer", new Date().toISOString());
      });
      console.log(JSON.stringify({ store: "whole-sqlite-checkpoint-in-one-azure-sql-row", reference, recovered_existing: before, persisted: true }));
    } finally { await store.close(); }
  } else {
    throw new Error("Use bootstrap, migrate, probe, verify-ledger, verify-cas, verify-offer-fence or verify-persistence");
  }
} finally {
  await pool.close();
}
