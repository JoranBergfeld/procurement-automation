import { createHash } from "node:crypto";
import sql from "mssql";
import { bootstrapSchema } from "./bootstrap.ts";
import { rollbackSqlTransaction } from "./transaction.ts";

const changes = [
  { version: 0, sql: bootstrapSchema },
  { version: 1, sql: "ALTER TABLE procurement.[checkpoint] ADD format_version int NOT NULL CONSTRAINT DF_checkpoint_format DEFAULT 1;" },
];
export const migrations = changes.map((migration) => ({
  ...migration, checksum: createHash("sha256").update(migration.sql).digest("hex"),
}));

export function planMigrations(applied: { version: number; checksum: string }[]) {
  for (const record of applied) {
    const migration = migrations.find((m) => m.version === record.version);
    if (!migration) throw new Error(`Unknown migration ${record.version}`);
    if (migration.checksum !== record.checksum) throw new Error(`Migration checksum mismatch at ${record.version}`);
  }
  return migrations.filter((m) => !applied.some((a) => a.version === m.version));
}

export type MigrationReplication =
  | { mode: "geo-secondary"; secondary_server: string; confirmed_at: string }
  | { mode: "single-region" };

// The migrate job's own account of one run, logged to its console so deployment evidence can tie it to the
// execution the promotion ledger names. A single-region database has no secondary, so no wait is required.
export function migrationStatement(input: { image: string; applied: number[]; replication: MigrationReplication; completedAt: string }) {
  const geo = input.replication.mode === "geo-secondary";
  return {
    source: "schema-migration" as const,
    image: input.image,
    completed_at: input.completedAt,
    applied: input.applied,
    primary_only: true,
    additive: true,
    replication: input.replication,
    replication_wait_required: geo,
    replication_wait_completed: geo,
  };
}
export type MigrationStatement = ReturnType<typeof migrationStatement>;

export async function migrateDatabase(pool: sql.ConnectionPool, image: string) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
  try {
    const primary = await new sql.Request(transaction).query<{ updateability: string }>(
      "SELECT CAST(DATABASEPROPERTYEX(DB_NAME(), 'Updateability') AS varchar(20)) AS updateability",
    );
    if (primary.recordset[0]?.updateability !== "READ_WRITE") throw new Error("Migration requires the primary database");
    const applied = await new sql.Request(transaction).query<{ version: number; checksum: string }>(
      "SELECT version, checksum FROM procurement.schema_migrations WITH (UPDLOCK, HOLDLOCK) ORDER BY version",
    );
    if (!applied.recordset.some((record) => record.version === 0)) throw new Error("SQL administrator bootstrap is required");
    const pending = planMigrations(applied.recordset);
    for (const migration of pending) {
      await new sql.Request(transaction).batch(migration.sql);
      await new sql.Request(transaction)
        .input("version", sql.Int, migration.version).input("checksum", sql.Char(64), migration.checksum)
        .input("image", sql.NVarChar(512), image)
        .query(`INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
          VALUES (@version, @checksum, USER_NAME(), SYSUTCDATETIME(), @image)`);
    }
    await transaction.commit();
    return { applied: pending.map((m) => m.version), primary_only: true, additive: true };
  } catch (error) {
    try { await rollbackSqlTransaction(transaction); } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Migration and rollback failed");
    }
    throw error;
  }
}
