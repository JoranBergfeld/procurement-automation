import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sql from "mssql";
import { initializeWorkspace } from "./initialize.ts";

export const bootstrapSchema = `
IF SCHEMA_ID('procurement') IS NULL EXEC('CREATE SCHEMA procurement AUTHORIZATION dbo');
IF OBJECT_ID('procurement.checkpoint') IS NULL
  CREATE TABLE procurement.[checkpoint] (
    id int NOT NULL PRIMARY KEY CHECK (id = 1),
    version bigint NOT NULL, payload varbinary(max) NOT NULL,
    sha256 char(64) NOT NULL, updated_at datetime2 NOT NULL,
    CONSTRAINT CK_checkpoint_size CHECK (DATALENGTH(payload) <= 16777216)
  );
IF OBJECT_ID('procurement.schema_migrations') IS NULL
  CREATE TABLE procurement.schema_migrations (
    version int NOT NULL PRIMARY KEY, checksum char(64) NOT NULL,
    applied_by sysname NOT NULL, applied_at datetime2 NOT NULL,
    image nvarchar(512) NOT NULL, replication_confirmed_at datetime2 NULL
  );`;

function sid(clientId: string): string {
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(clientId)) throw new Error("Invalid managed identity client ID");
  const [a, b, c, d, e] = clientId.split("-");
  const littleEndian = (part: string) => part.match(/../g)!.reverse().join("");
  return `0x${littleEndian(a)}${littleEndian(b)}${littleEndian(c)}${d}${e}`;
}

// WITH SID/TYPE E maps application identities by client ID, not ARM service-principal object ID.
export async function bootstrapDatabase(
  pool: sql.ConnectionPool, runtimeClient: string, migrationClient: string, image: string, retentionClient = "",
) {
  if (runtimeClient === migrationClient) throw new Error("Runtime and migration identities must differ");
  if (retentionClient && [runtimeClient, migrationClient].some((client) => client.toLowerCase() === retentionClient.toLowerCase())) {
    throw new Error("Retention identity must differ from runtime and migration");
  }
  if (retentionClient) sid(retentionClient);
  const checksum = createHash("sha256").update(bootstrapSchema).digest("hex");
  const history = await pool.request().query<{ checksum: string }>(
    "IF OBJECT_ID('procurement.schema_migrations') IS NOT NULL SELECT checksum FROM procurement.schema_migrations WHERE version = 0",
  );
  if (history.recordset?.[0] && history.recordset[0].checksum !== checksum) throw new Error("Bootstrap schema checksum mismatch");
  await pool.request().batch(bootstrapSchema);
  await pool.request().input("checksum", sql.Char(64), checksum).input("image", sql.NVarChar(512), image)
    .query(`IF EXISTS (SELECT 1 FROM procurement.schema_migrations WHERE version = 0 AND checksum <> @checksum)
      THROW 51005, 'Bootstrap schema checksum mismatch', 1;
      IF NOT EXISTS (SELECT 1 FROM procurement.schema_migrations WHERE version = 0)
        INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
        VALUES (0, @checksum, USER_NAME(), SYSUTCDATETIME(), @image);`);
  const directory = await mkdtemp(join(tmpdir(), "procurement-seed-"));
  try {
    const path = join(directory, "seed.sqlite");
    const db = new DatabaseSync(path);
    try { initializeWorkspace(db); } finally { db.close(); }
    const bytes = await readFile(path);
    await pool.request().input("payload", sql.VarBinary(sql.MAX), bytes)
      .input("sha256", sql.Char(64), createHash("sha256").update(bytes).digest("hex"))
      .query(`IF NOT EXISTS (SELECT 1 FROM procurement.[checkpoint] WITH (UPDLOCK, HOLDLOCK) WHERE id = 1)
        INSERT INTO procurement.[checkpoint] (id, version, payload, sha256, updated_at)
        VALUES (1, 1, @payload, @sha256, SYSUTCDATETIME())`);
  } finally { await rm(directory, { recursive: true, force: true }); }
  await pool.request().batch(`
    IF DATABASE_PRINCIPAL_ID('procurement_runtime') IS NULL
      CREATE USER procurement_runtime WITH SID = ${sid(runtimeClient)}, TYPE = E;
    IF DATABASE_PRINCIPAL_ID('procurement_migration') IS NULL
      CREATE USER procurement_migration WITH SID = ${sid(migrationClient)}, TYPE = E;
    IF (SELECT sid FROM sys.database_principals WHERE name = 'procurement_runtime') <> ${sid(runtimeClient)}
      THROW 51002, 'Runtime principal mismatch', 1;
    IF (SELECT sid FROM sys.database_principals WHERE name = 'procurement_migration') <> ${sid(migrationClient)}
      THROW 51003, 'Migration principal mismatch', 1;
    ${bootstrapGrants}
  `);
  if (retentionClient) {
    await pool.request().batch(`
      IF DATABASE_PRINCIPAL_ID('procurement_retention_job') IS NULL
        CREATE USER procurement_retention_job WITH SID = ${sid(retentionClient)}, TYPE = E;
      IF (SELECT sid FROM sys.database_principals WHERE name = 'procurement_retention_job') <> ${sid(retentionClient)}
        THROW 51024, 'Retention principal mismatch', 1;
      ${retentionMembership}
    `);
  }
  return { bootstrapped: true, store: "whole-sqlite-checkpoint-in-one-azure-sql-row" };
}

// Promotion reruns bootstrap, so the retention job's role membership must be safe to apply again.
export const retentionMembership = `
      ALTER ROLE procurement_retention ADD MEMBER procurement_retention_job;`;

// The least-privilege grants for the contained users bootstrap creates; exported so they can be exercised locally.
export const bootstrapGrants = `
    GRANT SELECT, UPDATE ON OBJECT::procurement.[checkpoint] TO procurement_runtime;
    -- Schema-wide so the ledger tables a later migration creates are writable without another bootstrap; nothing in the
    -- runtime grants deletes, and SQL Ledger rejects updates to the append-only change log.
    GRANT SELECT, INSERT, UPDATE ON SCHEMA::procurement TO procurement_runtime;
    DENY INSERT, DELETE ON OBJECT::procurement.[checkpoint] TO procurement_runtime;
    -- Verification needs only VIEW LEDGER CONTENT; any user may generate a digest. SQL Server 2022 has no separate
    -- GENERATE LEDGER DIGEST permission, and an unknown permission would fail this whole batch.
    GRANT VIEW LEDGER CONTENT TO procurement_runtime;
    DENY ALTER, TAKE OWNERSHIP ON SCHEMA::procurement TO procurement_runtime;
    DENY CREATE TABLE, ALTER ANY SCHEMA, ALTER ANY USER, ALTER ANY ROLE TO procurement_runtime;
    DENY SELECT, INSERT, UPDATE, DELETE ON OBJECT::procurement.schema_migrations TO procurement_runtime;
    GRANT CREATE TABLE TO procurement_migration;
    GRANT CREATE FUNCTION, ALTER ANY SECURITY POLICY TO procurement_migration;
    GRANT ENABLE LEDGER TO procurement_migration;
    GRANT ALTER ON SCHEMA::procurement TO procurement_migration;
    -- A schema-bound security policy needs REFERENCES on its target tables, which the migration creates and so cannot
    -- be named here, and SELECT/REFERENCES on its predicate functions, which the migration identity owns in a schema
    -- holding only those functions. The checkpoint and migration ledger never need binding.
    GRANT REFERENCES ON SCHEMA::procurement TO procurement_migration;
    DENY REFERENCES ON OBJECT::procurement.[checkpoint] TO procurement_migration;
    DENY REFERENCES ON OBJECT::procurement.schema_migrations TO procurement_migration;
    IF SCHEMA_ID('procurement_security') IS NULL EXEC('CREATE SCHEMA procurement_security AUTHORIZATION procurement_migration');
    IF (SELECT principal_id FROM sys.schemas WHERE name = 'procurement_security') <> DATABASE_PRINCIPAL_ID('procurement_migration')
      THROW 51026, 'procurement_security must be owned by the migration identity', 1;
    GRANT SELECT, INSERT, UPDATE ON OBJECT::procurement.schema_migrations TO procurement_migration;
    DENY SELECT, INSERT, UPDATE, DELETE ON OBJECT::procurement.[checkpoint] TO procurement_migration;
    IF DATABASE_PRINCIPAL_ID('procurement_retention') IS NULL CREATE ROLE procurement_retention;
    IF OBJECT_ID('procurement.case_data_key') IS NOT NULL
    BEGIN
      DENY UPDATE, DELETE ON OBJECT::procurement.case_data_key TO procurement_runtime;
      GRANT DELETE ON OBJECT::procurement.case_data_key TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_data_key (expires_at) TO procurement_retention;
    END;
    IF OBJECT_ID('procurement.case_key_shred') IS NOT NULL
    BEGIN
      DENY UPDATE, DELETE ON OBJECT::procurement.case_key_shred TO procurement_runtime;
      GRANT SELECT ON OBJECT::procurement.case_key_shred (key_id) TO procurement_retention;
      GRANT SELECT ON OBJECT::procurement.case_data_key (key_id) TO procurement_retention;
    END;
    IF OBJECT_ID('procurement.inference_call_key') IS NOT NULL
    BEGIN
      -- The runtime erases keys but may not extend or clear an expiry; retention erases due keys without reading them.
      DENY UPDATE ON OBJECT::procurement.inference_call_key (call_id, created_at, expires_at) TO procurement_runtime;
      GRANT SELECT ON OBJECT::procurement.inference_call_key (call_id, expires_at, erased_at) TO procurement_retention;
      GRANT UPDATE ON OBJECT::procurement.inference_call_key (secret, case_reference, erased_at) TO procurement_retention;
    END;
    -- A case fence is append-only for the runtime, beside its permanence trigger.
    IF OBJECT_ID('procurement.inference_call_case_fence') IS NOT NULL
      DENY UPDATE, DELETE ON OBJECT::procurement.inference_call_case_fence TO procurement_runtime;
    -- The journal-entry policy is not schema-bound, so the runtime needs SELECT on its predicate.
    IF OBJECT_ID('procurement_security.call_entry_access') IS NOT NULL
      GRANT SELECT ON OBJECT::procurement_security.call_entry_access TO procurement_runtime;`;
