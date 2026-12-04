import { createHash } from "node:crypto";
import sql from "mssql";
import type { CheckpointRepository } from "./checkpoint.ts";
import { MAX_CHECKPOINT_BYTES } from "./checkpoint.ts";
import { rollbackSqlTransaction } from "./transaction.ts";

export async function connectSql(env: NodeJS.ProcessEnv): Promise<sql.ConnectionPool> {
  const server = env.AZURE_SQL_SERVER ?? "";
  const database = env.AZURE_SQL_DATABASE ?? "";
  const clientId = env.AZURE_CLIENT_ID ?? "";
  if (!/^[a-z0-9.-]+\.database\.windows\.net$/.test(server) || !/^[a-zA-Z0-9_-]+$/.test(database) ||
      !/^[a-f0-9-]{36}$/i.test(clientId)) {
    throw new Error("AZURE_SQL_SERVER, AZURE_SQL_DATABASE and AZURE_CLIENT_ID are required for managed-identity SQL");
  }
  return new sql.ConnectionPool({
    server, database,
    authentication: { type: "azure-active-directory-msi-app-service", options: { clientId } },
    options: { encrypt: true, trustServerCertificate: false },
    pool: { min: 0, max: 2 },
    connectionTimeout: 30000,
    requestTimeout: 120000,
  }).connect();
}

export async function connectCheckpointRepository(env: NodeJS.ProcessEnv): Promise<CheckpointRepository> {
  const pool = await connectSql(env);
  return {
    async load() {
      const result = await pool.request().query<{ version: number; payload: Buffer; sha256: string; format_version: number }>(
        "SELECT version, payload, sha256, format_version FROM procurement.[checkpoint] WHERE id = 1",
      );
      const row = result.recordset[0];
      if (!row || row.format_version !== 1) throw new Error("Checkpoint migration is required");
      if (createHash("sha256").update(row.payload).digest("hex") !== row.sha256) throw new Error("Checkpoint integrity failure");
      return { version: Number(row.version), bytes: row.payload };
    },
    async compareExchange(expectedVersion, bytes) {
      if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
      const transaction = new sql.Transaction(pool);
      await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
      try {
        const result = await new sql.Request(transaction)
          .input("expected", sql.BigInt, expectedVersion)
          .input("payload", sql.VarBinary(sql.MAX), bytes)
          .input("sha256", sql.Char(64), createHash("sha256").update(bytes).digest("hex"))
          .query(`UPDATE procurement.[checkpoint] WITH (UPDLOCK, HOLDLOCK)
            SET version = version + 1, payload = @payload, sha256 = @sha256, updated_at = SYSUTCDATETIME()
            WHERE id = 1 AND version = @expected AND format_version = 1;
            IF @@ROWCOUNT <> 1 THROW 51001, 'Checkpoint conflict', 1;`);
        if (result.rowsAffected[0] !== 1) throw new Error("Checkpoint conflict");
        await transaction.commit();
      } catch (error) {
        try { await rollbackSqlTransaction(transaction); } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], "Checkpoint and rollback failed");
        }
        throw error;
      }
    },
    async close() { await pool.close(); },
  };
}
