import type sql from "mssql";

type SqlParameterType = Parameters<sql.Request["input"]>[1];

export type LedgerVerificationEvidence = {
  source: "azure-sql";
  check: "sql-ledger-from-configured-digest-storage" | "sql-ledger-against-generated-digest";
  status: "verified";
  database: string;
  observed_at: string;
  database_ledger: boolean;
  ledger_tables: { name: string; ledger_type: string }[];
  // True only when SQL compared the ledger with digests stored outside the database, which is what detects tampering
  // by someone who can rewrite the database itself. A freshly generated digest proves internal consistency only.
  independent_digest: boolean;
  digest_locations: unknown[];
  last_verified_block_id: string | null;
};

export class LedgerNotProvisionedError extends Error {}

export type LedgerProbe = LedgerVerificationEvidence
  | { status: "not-provisioned"; observed_at: string }
  | { status: "failed"; observed_at: string; failure: string };

const REQUIRED_TABLES: Record<string, string> = {
  workspace_change: "APPEND_ONLY_LEDGER_TABLE",
  workspace_row: "UPDATABLE_LEDGER_TABLE",
};

export async function verifyDatabaseLedger(
  pool: sql.ConnectionPool,
  nvarcharMax: SqlParameterType,
  scope: "workspace" | "case" = "workspace",
): Promise<LedgerVerificationEvidence> {
  const database = await pool.request().query<{ database_name: string; is_ledger_on: boolean | number; snapshot_isolation_state: number }>(
    "SELECT DB_NAME() AS database_name, is_ledger_on, snapshot_isolation_state FROM sys.databases WHERE database_id = DB_ID()",
  );
  const state = database.recordset[0];
  if (!state) throw new Error("SQL Ledger verification could not read the database state");
  const tables = await pool.request().query<{ name: string; ledger_type: string }>(
    `SELECT name, ledger_type_desc AS ledger_type FROM sys.tables
      WHERE schema_id = SCHEMA_ID('procurement') AND name IN ('${scope}_change', '${scope}_row') ORDER BY name`,
  );
  const ledgerTables = tables.recordset ?? [];
  const requiredTables = scope === "case"
    ? { case_change: "APPEND_ONLY_LEDGER_TABLE", case_row: "UPDATABLE_LEDGER_TABLE" } : REQUIRED_TABLES;
  const tablesReady = Object.entries(requiredTables)
    .every(([name, type]) => ledgerTables.some((table) => table.name === name && table.ledger_type === type));
  if (Number(state.is_ledger_on) !== 1 && !tablesReady) {
    throw new LedgerNotProvisionedError("SQL Ledger verification requires the procurement ledger tables or a Ledger-enabled database");
  }
  // sp_verify_database_ledger refuses to run otherwise. Azure SQL Database enables it by default; SQL Server does not.
  if (Number(state.snapshot_isolation_state) !== 1) {
    throw new Error("SQL Ledger verification requires ALLOW_SNAPSHOT_ISOLATION ON for the database");
  }

  const configured = await pool.request().query<{ digest_locations: string | null }>(`DECLARE @locations nvarchar(max) =
    (SELECT * FROM sys.database_ledger_digest_locations FOR JSON AUTO, INCLUDE_NULL_VALUES);
    SELECT COALESCE(@locations, N'[]') AS digest_locations;`);
  const serialized = configured.recordset[0]?.digest_locations ?? "[]";
  const digestLocations: unknown = JSON.parse(serialized);
  if (!Array.isArray(digestLocations)) throw new Error("SQL Ledger digest locations are malformed");

  const independent = digestLocations.length > 0;
  let verified: { recordset?: { last_verified_block_id?: string | number }[] };
  if (independent) {
    verified = await pool.request()
      .input("digest_locations", nvarcharMax, serialized)
      .query("EXEC sys.sp_verify_database_ledger_from_digest_storage @digest_locations = @digest_locations;");
  } else {
    // Without external digest storage (#29), verify every ledger block against a digest generated now. This detects
    // tampering with ledger rows or history that bypassed the ledger, but not a rewrite of the whole database.
    const generated = await pool.request().query<{ latest_digest: string }>("EXEC sys.sp_generate_database_ledger_digest;");
    const digest = generated.recordset[0]?.latest_digest;
    if (!digest) throw new Error("SQL Ledger did not generate a database digest");
    verified = await pool.request().input("digests", nvarcharMax, `[${digest}]`)
      .query("EXEC sys.sp_verify_database_ledger @digests = @digests;");
  }
  const block = verified.recordset?.[0]?.last_verified_block_id;

  return {
    source: "azure-sql",
    check: independent ? "sql-ledger-from-configured-digest-storage" : "sql-ledger-against-generated-digest",
    status: "verified",
    database: state.database_name,
    observed_at: new Date().toISOString(),
    database_ledger: Number(state.is_ledger_on) === 1,
    ledger_tables: ledgerTables,
    independent_digest: independent,
    digest_locations: digestLocations,
    last_verified_block_id: block === undefined || block === null ? null : String(block),
  };
}

// The promotion probe records the outcome instead of failing, so a missing migration or a failed verification is an
// explicit gap in the deployment evidence rather than a lost probe log.
export async function probeDatabaseLedger(pool: sql.ConnectionPool, nvarcharMax: SqlParameterType): Promise<LedgerProbe> {
  try {
    return await verifyDatabaseLedger(pool, nvarcharMax);
  } catch (error) {
    const observed_at = new Date().toISOString();
    if (error instanceof LedgerNotProvisionedError) return { status: "not-provisioned", observed_at };
    return { status: "failed", observed_at, failure: (error as Error).message.slice(0, 200) };
  }
}
