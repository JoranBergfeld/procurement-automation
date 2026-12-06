import sql from "mssql";
import { connectSql, connectCheckpointRepository, geoPartners } from "./azure-sql.ts";
import type { CheckpointRepository } from "./checkpoint.ts";
import { createHash } from "node:crypto";
import { bootstrapDatabase } from "./bootstrap.ts";
import { migrateDatabase, migrationStatement, type MigrationReplication } from "./migrations.ts";
import { probeDatabaseLedger, verifyDatabaseLedger } from "./ledger.ts";
import { openCheckpointWorkspace } from "./checkpoint.ts";
import { rollbackSqlTransaction } from "./transaction.ts";
import {
  LEDGER_AUTHORITATIVE, connectLedgerRepository, exportLedgerToCheckpoint, importCheckpointToLedger, readLedgerImage, storeAuthority,
  verifyLedgerChain,
} from "./azure-sql-ledger.ts";
import { sqlCaseLedgerBackend } from "./azure-sql-case-ledger.ts";
import { caseLedgerRepository } from "./case-ledger.ts";
import { assertCaseLedgerSyntheticOnly } from "./case-retention-job.ts";
import { migrateWorkspaceToCaseLedger, syntheticPartitionRetention } from "./case-workspaces.ts";
import { LEDGER_STORE, openLedgerWorkspace, type LedgerRepository } from "./ledger-store.ts";
import type { WorkspaceStore } from "./workspace.ts";

// With the ledger as the system of record there is no checkpoint to re-commit, so the fence confirms the ledger head.
async function probeLedgerFence(env: NodeJS.ProcessEnv): Promise<Record<string, unknown>> {
  let repository: LedgerRepository | undefined;
  try {
    if (geoPartners(env).length === 0) return { mode: "single-region-primary-commit", confirmed: null, reason: "no-geo-secondary-configured" };
    repository = await connectLedgerRepository(env);
    const { head } = await repository.read(Number.MAX_SAFE_INTEGER);
    if (!head) throw new Error("The ledger is empty");
    const confirmation = await repository.confirmOnSecondary!({ version: head.sequence, sha256: head.sha256, committedAt: head.committedAt },
      Number(env.OFFER_CONFIRMATION_TIMEOUT_MS ?? 30_000));
    return { mode: "geo-secondary", commit: "existing-ledger-head", ...confirmation };
  } catch (error) {
    return { mode: "geo-secondary", confirmed: false, failure: `fence-probe-error: ${(error as Error).message.slice(0, 200)}` };
  } finally {
    await repository?.close();
  }
}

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
    console.log(JSON.stringify(await bootstrapDatabase(pool, process.env.RUNTIME_CLIENT_ID ?? "", process.env.MIGRATION_CLIENT_ID ?? "",
      process.env.RELEASE_IMAGE ?? "", process.env.RETENTION_CLIENT_ID ?? "")));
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
      HAS_PERMS_BY_NAME('procurement.checkpoint', 'OBJECT', 'UPDATE') AS update_checkpoint,
      HAS_PERMS_BY_NAME('procurement.workspace_change', 'OBJECT', 'INSERT') AS append_ledger,
      HAS_PERMS_BY_NAME(DB_NAME(), 'DATABASE', 'VIEW LEDGER CONTENT') AS view_ledger_content
      FROM sys.database_principals WHERE name = USER_NAME()`);
    // The migration identity is denied the checkpoint row, so only identities that may read it report the authority.
    const authority = permissions.recordset[0]?.read_checkpoint === 1 ? await storeAuthority(pool) : null;
    const ledgerAuthoritative = authority === LEDGER_AUTHORITATIVE;
    const result: Record<string, unknown> = {
      source: "azure-sql", observed_at: new Date().toISOString(), database: process.env.AZURE_SQL_DATABASE,
      store: "whole-sqlite-checkpoint-in-one-azure-sql-row", permissions: permissions.recordset[0],
      // The checkpoint row stays as the authority flag; once the ledger holds the record, it is the store in use.
      store_authority: ledgerAuthoritative ? "ledger" : authority === null ? null : "checkpoint",
      ledger_store: ledgerAuthoritative ? LEDGER_STORE : null,
      offer_secondary_confirmation: null,
    };
    if (ledgerAuthoritative) {
      try { result.ledger_chain = await verifyLedgerChain(pool); } catch (error) {
        result.ledger_chain = { verified: false, failure: (error as Error).message.slice(0, 200) };
      }
    }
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
      result.offer_secondary_confirmation = ledgerAuthoritative ? await probeLedgerFence(process.env) : await probeSecondaryFence(process.env);
      // Every promotion runs this probe, so it is where live SQL Ledger verification is observed.
      result.sql_ledger = await probeDatabaseLedger(pool, sql.NVarChar(sql.MAX));
    }
    if (permissions.recordset[0]?.database_user === "procurement_migration") {
      result.migrations = (await pool.request().query("SELECT version, checksum, applied_by, applied_at, image, replication_confirmed_at FROM procurement.schema_migrations ORDER BY version")).recordset;
    }
    console.log(JSON.stringify(result));
  } else if (mode === "verify-ledger" || mode === "verify-case-ledger") {
    console.log(JSON.stringify(await verifyDatabaseLedger(pool, sql.NVarChar(sql.MAX), mode === "verify-case-ledger" ? "case" : "workspace")));
  } else if (mode === "verify-ledger-chain") {
    const chain = await verifyLedgerChain(pool);
    console.log(JSON.stringify({ source: "azure-sql", check: "ledger-hash-chain", observed_at: new Date().toISOString(), ...chain }));
    if (!chain.verified) process.exitCode = 1;
  } else if (mode === "import-checkpoint") {
    // Cutover is a one-way switch of the system of record; it runs only when the operator asks for it explicitly.
    if (process.env.ALLOW_LEDGER_CUTOVER !== "true") throw new Error("Explicit ALLOW_LEDGER_CUTOVER is required");
    console.log(JSON.stringify({ source: "azure-sql", ...(await importCheckpointToLedger(pool)) }));
  } else if (mode === "export-ledger-to-checkpoint") {
    if (process.env.ALLOW_LEDGER_ROLLBACK !== "true") throw new Error("Explicit ALLOW_LEDGER_ROLLBACK is required");
    console.log(JSON.stringify({ source: "azure-sql", ...(await exportLedgerToCheckpoint(pool)) }));
  } else if (mode === "migrate-to-case-ledger") {
    // Synthetic-only: the legacy store keeps its plaintext in append-only tables that crypto-shredding cannot reach.
    if (process.env.ALLOW_CASE_LEDGER_MIGRATION !== "true") throw new Error("Explicit ALLOW_CASE_LEDGER_MIGRATION is required");
    assertCaseLedgerSyntheticOnly(process.env);
    const ledgerAuthoritative = (await storeAuthority(pool)) === LEDGER_AUTHORITATIVE;
    let image: Buffer;
    if (ledgerAuthoritative) image = (await readLedgerImage(pool)).bytes;
    else {
      const repository = await connectCheckpointRepository(process.env);
      try { image = (await repository.load()).bytes; } finally { await repository.close(); }
    }
    const backend = sqlCaseLedgerBackend(pool);
    // Optional comma-separated case references, each split into its own partition before shared is first seeded.
    const cases = (process.env.CASE_LEDGER_SPLIT_CASES ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    const result = await migrateWorkspaceToCaseLedger(image, {
      repository: (id) => caseLedgerRepository(backend, id, syntheticPartitionRetention(process.env, id)),
    }, ledgerAuthoritative ? "migrated-from-workspace-ledger" : "migrated-from-checkpoint",
      { ...(cases.length ? { cases } : {}), requirePartitions: process.env.CASE_LEDGER_REQUIRE_PARTITIONS === "true" });
    console.log(JSON.stringify({ source: "azure-sql", synthetic_only: true, from: ledgerAuthoritative ? "ledger" : "checkpoint",
      source_sha256: createHash("sha256").update(image).digest("hex"), ...result }));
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
    const fence = (await storeAuthority(pool)) === LEDGER_AUTHORITATIVE ? await probeLedgerFence(process.env) : await probeSecondaryFence(process.env);
    console.log(JSON.stringify({ source: "azure-sql", check: "offer-secondary-fence", observed_at: new Date().toISOString(), ...fence }));
    if (fence.confirmed !== true) process.exitCode = 1;
  } else if (mode === "verify-persistence") {
    const ledgerAuthoritative = (await storeAuthority(pool)) === LEDGER_AUTHORITATIVE;
    const store: WorkspaceStore = ledgerAuthoritative
      ? await openLedgerWorkspace(await connectLedgerRepository(process.env))
      : await openCheckpointWorkspace(await connectCheckpointRepository(process.env));
    try {
      const reference = process.env.PERSISTENCE_PROBE_REFERENCE;
      if (!reference || !/^DATASTORE-PROBE-[A-Za-z0-9-]+$/.test(reference)) throw new Error("Unique PERSISTENCE_PROBE_REFERENCE is required");
      const before = await store.run((db) => Boolean(db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)));
      if (!before) await store.run((db) => {
        db.prepare("INSERT INTO cases VALUES (?, ?, ?, 1, ?)").run(reference, "Synthetic durability probe", "synthetic-store-observer", new Date().toISOString());
      });
      console.log(JSON.stringify({ store: ledgerAuthoritative ? LEDGER_STORE : "whole-sqlite-checkpoint-in-one-azure-sql-row",
        reference, recovered_existing: before, persisted: true }));
    } finally { await store.close(); }
  } else {
    throw new Error("Use bootstrap, migrate, probe, verify-ledger, verify-case-ledger, verify-ledger-chain, verify-cas, verify-offer-fence, " +
      "verify-persistence, import-checkpoint, export-ledger-to-checkpoint or migrate-to-case-ledger");
  }
} finally {
  await pool.close();
}
