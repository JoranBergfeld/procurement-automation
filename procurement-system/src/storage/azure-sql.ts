import { createHash } from "node:crypto";
import sql from "mssql";
import type { CheckpointRepository } from "./checkpoint.ts";
import { MAX_CHECKPOINT_BYTES } from "./checkpoint.ts";
import { rollbackSqlTransaction } from "./transaction.ts";
import type { CheckpointCommit, SecondaryConfirmation } from "./workspace.ts";

const SQL_HOST_SUFFIX = ".database.windows.net";
export const SECONDARY_CONFIRMATION_METHOD = "sp_wait_for_database_copy_sync+secondary-checkpoint-read";

export async function connectSql(env: NodeJS.ProcessEnv, serverOverride?: string): Promise<sql.ConnectionPool> {
  const server = serverOverride ?? env.AZURE_SQL_SERVER ?? "";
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

/** The two logical servers of the failover group; either can be the primary after a failover. */
export function geoPartners(env: NodeJS.ProcessEnv): string[] {
  const partners = (env.AZURE_SQL_GEO_PARTNERS ?? "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean);
  if (partners.length === 0) return [];
  if (partners.length !== 2 || partners[0] === partners[1] || partners.some((name) => !/^[a-z0-9-]+$/.test(name))) {
    throw new Error("AZURE_SQL_GEO_PARTNERS must name the two logical servers of the failover group");
  }
  return partners;
}

// mssql accepts a per-request timeout that its published types omit.
const TimedRequest = sql.Request as unknown as new (pool: sql.ConnectionPool, overrides: { requestTimeout: number }) => sql.Request;
const timed = (pool: sql.ConnectionPool, ms: number) => new TimedRequest(pool, { requestTimeout: Math.max(Math.ceil(ms), 1) });

export type SecondaryFence = (commit: CheckpointCommit, timeoutMs: number) => Promise<SecondaryConfirmation>;
// What the fence reads on the secondary: the committed version and digest of the system of record.
export type FenceSource = { method: string; query: string };
export const CHECKPOINT_FENCE_SOURCE: FenceSource = {
  method: SECONDARY_CONFIRMATION_METHOD,
  query: "SELECT version, sha256, SYSUTCDATETIME() AS observed_at FROM procurement.[checkpoint] WHERE id = 1",
};

/**
 * An offer-specific geo fence. After a checkpoint commit it waits for the current geo-secondary to acknowledge every
 * committed transaction, then reads the checkpoint row from that secondary and requires the committed version there.
 * Replication-link health is never consulted, and every failure or overrun is an unconfirmed result.
 */
export function secondaryFence(
  primary: sql.ConnectionPool, partners: string[], database: string,
  connectSecondary: (server: string) => Promise<sql.ConnectionPool>,
  source: FenceSource = CHECKPOINT_FENCE_SOURCE,
): { confirm: SecondaryFence; close(): Promise<void> } {
  let secondary: { server: string; pool: sql.ConnectionPool } | undefined;
  const drop = async () => {
    const stale = secondary;
    secondary = undefined;
    try { await stale?.pool.close(); } catch { /* A broken secondary connection is simply reopened. */ }
  };
  const within = <T>(work: Promise<T>, ms: number) => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("secondary-confirmation-timeout")), Math.max(ms, 1));
    work.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
  return {
    async confirm(commit, timeoutMs) {
      const started = Date.now();
      const remaining = () => timeoutMs - (Date.now() - started);
      const observed: Pick<SecondaryConfirmation, "primary_server" | "secondary_server" | "secondary_version" | "secondary_observed_at"> =
        { primary_server: null, secondary_server: null, secondary_version: null, secondary_observed_at: null };
      const result = (failure: string | null): SecondaryConfirmation => ({
        confirmed: failure === null, method: source.method, checkpoint_version: commit.version,
        checkpoint_sha256: commit.sha256, primary_committed_at: commit.committedAt, ...observed,
        confirmed_at: failure === null ? new Date().toISOString() : null, elapsed_ms: Date.now() - started,
        timeout_ms: timeoutMs, failure,
      });
      try {
        const name = await within(timed(primary, remaining())
          .query<{ name: string }>("SELECT CAST(@@SERVERNAME AS nvarchar(128)) AS name"), remaining());
        observed.primary_server = String(name.recordset[0]?.name ?? "").toLowerCase();
        const target = partners.find((partner) => partner !== observed.primary_server);
        if (!partners.includes(observed.primary_server) || !target) return result("primary-is-not-a-configured-geo-partner");
        observed.secondary_server = target;
        const barrier = timed(primary, remaining())
          .input("server", sql.NVarChar(128), target).input("database", sql.NVarChar(128), database);
        const waited = barrier.query<{ result: number }>(`DECLARE @result int;
          EXEC @result = sys.sp_wait_for_database_copy_sync @target_server = @server, @target_database = @database;
          SELECT @result AS result;`);
        try {
          const outcome = await within(waited, remaining());
          if (outcome.recordset[0]?.result !== 0) return result("copy-sync-wait-failed");
        } catch (error) {
          barrier.cancel();
          waited.catch(() => undefined);
          throw error;
        }
        for (;;) {
          if (remaining() <= 0) return result("secondary-behind-at-timeout");
          if (secondary?.server !== target) {
            await drop();
            secondary = { server: target, pool: await within(connectSecondary(`${target}${SQL_HOST_SUFFIX}`), remaining()) };
          }
          const row = (await within(timed(secondary.pool, remaining())
            .query<{ version: number; sha256: string; observed_at: Date }>(source.query), remaining())).recordset[0];
          observed.secondary_version = row ? Number(row.version) : null;
          observed.secondary_observed_at = row ? new Date(row.observed_at).toISOString() : null;
          if (row && Number(row.version) === commit.version) {
            return result(row.sha256 === commit.sha256 ? null : "secondary-checkpoint-differs-from-commit");
          }
          // A later version on the secondary means this commit was applied there before it.
          if (row && Number(row.version) > commit.version) return result(null);
          await new Promise((resolve) => setTimeout(resolve, Math.min(200, Math.max(remaining(), 1))));
        }
      } catch (error) {
        await drop();
        const message = (error as Error)?.message ?? "";
        return result(message === "secondary-confirmation-timeout" || remaining() <= 0
          ? "secondary-behind-at-timeout" : `secondary-confirmation-error: ${message.slice(0, 200)}`);
      }
    },
    close: drop,
  };
}

export async function connectCheckpointRepository(env: NodeJS.ProcessEnv): Promise<CheckpointRepository> {
  const partners = geoPartners(env);
  const pool = await connectSql(env);
  const fence = partners.length === 2
    ? secondaryFence(pool, partners, env.AZURE_SQL_DATABASE ?? "", (server) => connectSql(env, server)) : undefined;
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
    async version() {
      const result = await pool.request().query<{ version: number }>(
        "SELECT version FROM procurement.[checkpoint] WHERE id = 1 AND format_version = 1",
      );
      const row = result.recordset[0];
      if (!row) throw new Error("Checkpoint migration is required");
      return Number(row.version);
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
      // Read after the commit returns, so the primary's own clock bounds the commit time from above.
      // The commit stands even if this read fails; the adapter then falls back to its own later clock.
      try {
        const clock = await pool.request().query<{ now: Date }>("SELECT SYSUTCDATETIME() AS now");
        return { committedAt: new Date(clock.recordset[0].now).toISOString() };
      } catch { return undefined; }
    },
    ...(fence ? { confirmOnSecondary: fence.confirm } : {}),
    async close() {
      await fence?.close();
      await pool.close();
    },
  };
}
