import type sql from "mssql";

type SqlParameterType = Parameters<sql.Request["input"]>[1];

export type LedgerVerificationEvidence = {
  source: "azure-sql";
  check: "sql-ledger-from-configured-digest-storage";
  status: "verified";
  database: string;
  observed_at: string;
  digest_locations: unknown[];
};

export async function verifyDatabaseLedger(
  pool: sql.ConnectionPool,
  nvarcharMax: SqlParameterType,
): Promise<LedgerVerificationEvidence> {
  const database = await pool.request().query<{ database_name: string; is_ledger_on: boolean | number }>(
    "SELECT DB_NAME() AS database_name, is_ledger_on FROM sys.databases WHERE database_id = DB_ID()",
  );
  const state = database.recordset[0];
  if (!state || Number(state.is_ledger_on) !== 1) {
    throw new Error("SQL Ledger verification requires a Ledger-enabled database");
  }

  const configured = await pool.request().query<{ digest_locations: string | null }>(`DECLARE @locations nvarchar(max) =
    (SELECT * FROM sys.database_ledger_digest_locations FOR JSON AUTO, INCLUDE_NULL_VALUES);
    SELECT COALESCE(@locations, N'[]') AS digest_locations;`);
  const serialized = configured.recordset[0]?.digest_locations ?? "[]";
  const digestLocations: unknown = JSON.parse(serialized);
  if (!Array.isArray(digestLocations) || digestLocations.length === 0) {
    throw new Error("SQL Ledger verification requires configured external digest storage");
  }

  await pool.request()
    .input("digest_locations", nvarcharMax, serialized)
    .query("EXEC sys.sp_verify_database_ledger_from_digest_storage @digest_locations = @digest_locations;");

  return {
    source: "azure-sql",
    check: "sql-ledger-from-configured-digest-storage",
    status: "verified",
    database: state.database_name,
    observed_at: new Date().toISOString(),
    digest_locations: digestLocations,
  };
}
