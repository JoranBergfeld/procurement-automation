import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sql from "mssql";
import { connectSql, geoPartners, secondaryFence, type FenceSource } from "./azure-sql.ts";
import { MAX_CHECKPOINT_BYTES } from "./checkpoint.ts";
import {
  LEDGER_GENESIS_SHA256, ledgerConflict, restoreDatabase, snapshotChange, verifyChain,
  type LedgerChange, type LedgerRead, type LedgerRepository,
} from "./ledger-store.ts";
import { rollbackSqlTransaction } from "./transaction.ts";

// checkpoint.format_version records which store is the system of record: 1 is the whole-image checkpoint and 2 the
// ledger tables. Each store's reads and writes require its own value, so the switch is one row update in either
// direction, and a replica still running the other store fails closed instead of diverging.
export const CHECKPOINT_AUTHORITATIVE = 1;
export const LEDGER_AUTHORITATIVE = 2;

export const LEDGER_FENCE_SOURCE: FenceSource = {
  method: "sp_wait_for_database_copy_sync+secondary-ledger-read",
  query: `SELECT TOP 1 sequence AS version, sha256, SYSUTCDATETIME() AS observed_at
    FROM procurement.workspace_change ORDER BY sequence DESC`,
};

const AUTHORITY = (hint: string) => `DECLARE @format int = (SELECT format_version FROM procurement.[checkpoint] ${hint} WHERE id = 1);
  IF @format IS NULL OR @format <> ${LEDGER_AUTHORITATIVE} THROW 51010, 'The ledger store is not the system of record', 1;`;

async function inTransaction<T>(pool: sql.ConnectionPool, isolation: number, work: (transaction: sql.Transaction) => Promise<T>) {
  const transaction = new sql.Transaction(pool);
  await transaction.begin(isolation);
  try {
    const result = await work(transaction);
    await transaction.commit();
    return result;
  } catch (error) {
    try { await rollbackSqlTransaction(transaction); } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], "Ledger transaction and rollback failed");
    }
    throw error;
  }
}

type HeadRow = { sequence: string | number; sha256: string; sequences_json: string; committed_at: Date; full: boolean | number; schema_json: string | null };
type RowRow = { row_id: string; table_name: string; row_key: string; row_data: string | null };

async function readLedger(transaction: sql.Transaction, after: number, touched: string[]): Promise<LedgerRead> {
  const result = await new sql.Request(transaction)
    .input("after", sql.BigInt, after).input("touched", sql.NVarChar(sql.MAX), JSON.stringify(touched))
    .query(`${AUTHORITY("")}
      DECLARE @head bigint = (SELECT MAX(sequence) FROM procurement.workspace_change);
      DECLARE @full bit = CASE WHEN @after = 0 OR EXISTS (SELECT 1 FROM procurement.workspace_change
        WHERE sequence > @after AND schema_json IS NOT NULL) THEN 1 ELSE 0 END;
      SELECT sequence, sha256, sequences_json, committed_at, @full AS [full],
        CASE WHEN @full = 1 THEN (SELECT TOP 1 schema_json FROM procurement.workspace_change
          WHERE schema_json IS NOT NULL ORDER BY sequence DESC) END AS schema_json
      FROM procurement.workspace_change WHERE sequence = @head;
      IF @full = 1
        SELECT row_id, table_name, row_key, row_data FROM procurement.workspace_row WHERE row_data IS NOT NULL;
      ELSE
        SELECT row_id, table_name, row_key, row_data FROM procurement.workspace_row
        WHERE sequence > @after OR row_id IN (SELECT value FROM OPENJSON(@touched));`);
  const sets = result.recordsets as unknown as [HeadRow[], RowRow[]];
  const head = sets[0][0];
  return {
    head: head ? {
      sequence: Number(head.sequence), sha256: head.sha256, sequences: head.sequences_json,
      committedAt: new Date(head.committed_at).toISOString(),
    } : null,
    full: head ? Boolean(head.full) : after === 0,
    schema: head?.schema_json ?? null,
    rows: (sets[1] ?? []).map((row) => ({ rowId: row.row_id, table: row.table_name, key: row.row_key, data: row.row_data })),
  };
}

async function appendLedger(transaction: sql.Transaction, change: LedgerChange) {
  try {
    await new sql.Request(transaction)
      .input("sequence", sql.BigInt, change.sequence).input("previous", sql.Char(64), change.previousSha256)
      .input("sha256", sql.Char(64), change.sha256).input("rows_sha256", sql.Char(64), change.rowsSha256)
      .input("row_count", sql.Int, change.rows.length).input("schema", sql.NVarChar(sql.MAX), change.schema)
      .input("sequences", sql.NVarChar(sql.MAX), change.sequences).input("source", sql.NVarChar(400), change.source)
      .input("rows", sql.NVarChar(sql.MAX), JSON.stringify(change.rows.map((row) => [row.rowId, row.table, row.key, row.data])))
      .input("genesis", sql.Char(64), LEDGER_GENESIS_SHA256)
      // Locking the authority row first serializes appends with each other and with an export back to the checkpoint.
      .query(`${AUTHORITY("WITH (UPDLOCK, HOLDLOCK)")}
        DECLARE @head bigint, @head_sha char(64);
        SELECT TOP 1 @head = sequence, @head_sha = sha256 FROM procurement.workspace_change ORDER BY sequence DESC;
        IF COALESCE(@head, 0) + 1 <> @sequence OR COALESCE(@head_sha, @genesis) <> @previous
          THROW 51001, 'Checkpoint conflict', 1;
        INSERT INTO procurement.workspace_change
          (sequence, previous_sha256, sha256, rows_sha256, row_count, schema_json, sequences_json, source)
        VALUES (@sequence, @previous, @sha256, @rows_sha256, @row_count, @schema, @sequences, @source);
        DECLARE @changed TABLE (row_id char(64) PRIMARY KEY, table_name nvarchar(128), row_key nvarchar(max), row_data nvarchar(max));
        INSERT INTO @changed SELECT row_id, table_name, row_key, row_data FROM OPENJSON(@rows)
          WITH (row_id char(64) '$[0]', table_name nvarchar(128) '$[1]', row_key nvarchar(max) '$[2]', row_data nvarchar(max) '$[3]');
        UPDATE w SET table_name = c.table_name, row_key = c.row_key, row_data = c.row_data, sequence = @sequence
          FROM procurement.workspace_row AS w JOIN @changed AS c ON c.row_id = w.row_id;
        INSERT INTO procurement.workspace_row (row_id, table_name, row_key, row_data, sequence)
          SELECT c.row_id, c.table_name, c.row_key, c.row_data, @sequence FROM @changed AS c
          WHERE NOT EXISTS (SELECT 1 FROM procurement.workspace_row AS w WHERE w.row_id = c.row_id);
        IF @schema IS NOT NULL
          UPDATE w SET row_data = NULL, sequence = @sequence FROM procurement.workspace_row AS w
          WHERE w.row_data IS NOT NULL AND NOT EXISTS (SELECT 1 FROM @changed AS c WHERE c.row_id = w.row_id);`);
  } catch (error) {
    const number = (error as { number?: number }).number;
    if (number === 51001 || number === 2627 || number === 2601) throw ledgerConflict(change.sequence);
    throw error;
  }
}

/** The ledger repository over one primary pool. Reads use snapshot isolation so a read never sees half a change. */
export function sqlLedgerRepository(pool: sql.ConnectionPool, extras: Pick<LedgerRepository, "confirmOnSecondary"> & { close?(): Promise<void> } = {}): LedgerRepository {
  return {
    read: (after, touched = []) => inTransaction(pool, sql.ISOLATION_LEVEL.SNAPSHOT, (transaction) => readLedger(transaction, after, touched)),
    async append(change) {
      await inTransaction(pool, sql.ISOLATION_LEVEL.READ_COMMITTED, (transaction) => appendLedger(transaction, change));
      // As with the checkpoint, the primary's clock read after commit bounds the commit time from above.
      try {
        const clock = await pool.request().query<{ now: Date }>("SELECT SYSUTCDATETIME() AS now");
        return { committedAt: new Date(clock.recordset[0].now).toISOString() };
      } catch { return undefined; }
    },
    ...(extras.confirmOnSecondary ? { confirmOnSecondary: extras.confirmOnSecondary } : {}),
    async close() {
      await extras.close?.();
    },
  };
}

export async function connectLedgerRepository(env: NodeJS.ProcessEnv): Promise<LedgerRepository> {
  const partners = geoPartners(env);
  const pool = await connectSql(env);
  const fence = partners.length === 2
    ? secondaryFence(pool, partners, env.AZURE_SQL_DATABASE ?? "", (server) => connectSql(env, server), LEDGER_FENCE_SOURCE) : undefined;
  return sqlLedgerRepository(pool, {
    ...(fence ? { confirmOnSecondary: fence.confirm } : {}),
    async close() {
      await fence?.close();
      await pool.close();
    },
  });
}

/** Which store currently holds the system of record. */
export async function storeAuthority(pool: sql.ConnectionPool): Promise<number | null> {
  const result = await pool.request().query<{ format_version: number }>("SELECT format_version FROM procurement.[checkpoint] WHERE id = 1");
  return result.recordset[0] ? Number(result.recordset[0].format_version) : null;
}

/**
 * Cutover: copies the verified checkpoint image into the ledger as its genesis change and makes the ledger the system
 * of record, in one serializable transaction. Writers on the checkpoint are locked out for its duration and fail
 * closed after it. Running it again after the switch only reports the existing genesis.
 */
export async function importCheckpointToLedger(pool: sql.ConnectionPool) {
  return inTransaction(pool, sql.ISOLATION_LEVEL.SERIALIZABLE, async (transaction) => {
    const checkpoint = (await new sql.Request(transaction).query<{ version: string | number; payload: Buffer; sha256: string; format_version: number }>(
      "SELECT version, payload, sha256, format_version FROM procurement.[checkpoint] WITH (UPDLOCK, HOLDLOCK) WHERE id = 1")).recordset[0];
    if (!checkpoint) throw new Error("No checkpoint to import");
    if (Number(checkpoint.format_version) === LEDGER_AUTHORITATIVE) {
      const genesis = (await new sql.Request(transaction).query<{ source: string | null; sha256: string }>(
        "SELECT source, sha256 FROM procurement.workspace_change WHERE sequence = 1")).recordset[0];
      return { imported: false, already_ledger: true, genesis_source: genesis?.source ?? null, genesis_sha256: genesis?.sha256 ?? null };
    }
    if (Number(checkpoint.format_version) !== CHECKPOINT_AUTHORITATIVE) throw new Error("Unknown checkpoint format");
    if (createHash("sha256").update(checkpoint.payload).digest("hex") !== checkpoint.sha256) throw new Error("Checkpoint integrity failure");
    const existing = (await new sql.Request(transaction).query<{ n: number }>(
      "SELECT (SELECT COUNT(*) FROM procurement.workspace_change) + (SELECT COUNT(*) FROM procurement.workspace_row) AS n")).recordset[0];
    if (Number(existing?.n) !== 0) throw new Error("The ledger tables are not empty; refusing to import over them");
    const directory = await mkdtemp(join(tmpdir(), "procurement-import-"));
    let change: LedgerChange;
    try {
      const path = join(directory, "checkpoint.sqlite");
      await writeFile(path, checkpoint.payload);
      const db = new DatabaseSync(path);
      try { change = snapshotChange(db, `checkpoint:v${checkpoint.version}:${checkpoint.sha256}`); } finally { db.close(); }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
    await new sql.Request(transaction).input("format", sql.Int, LEDGER_AUTHORITATIVE)
      .query("UPDATE procurement.[checkpoint] SET format_version = @format, updated_at = SYSUTCDATETIME() WHERE id = 1");
    await appendLedger(transaction, change);
    return {
      imported: true, checkpoint_version: Number(checkpoint.version), checkpoint_sha256: checkpoint.sha256,
      genesis_sha256: change.sha256, rows: change.rows.length,
    };
  });
}

/**
 * Rollback: rebuilds the workspace from the ledger head and writes it back as the next checkpoint version, making the
 * checkpoint the system of record again. The ledger tables are left in place; a later import requires them emptied.
 */
/** The whole ledger as one SQLite workspace image, read at a single snapshot. */
export async function readLedgerImage(pool: sql.ConnectionPool) {
  const read = await inTransaction(pool, sql.ISOLATION_LEVEL.SNAPSHOT, (transaction) => readLedger(transaction, 0, []));
  if (!read.head) throw new Error("The ledger is empty");
  const directory = await mkdtemp(join(tmpdir(), "procurement-export-"));
  try {
    const path = join(directory, "workspace.sqlite");
    restoreDatabase(path, read).close();
    return { head: read.head, bytes: await readFile(path) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function exportLedgerToCheckpoint(pool: sql.ConnectionPool) {
  const { head, bytes } = await readLedgerImage(pool);
  if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded; the ledger cannot be exported to one row");
  const digest = createHash("sha256").update(bytes).digest("hex");
  return inTransaction(pool, sql.ISOLATION_LEVEL.READ_COMMITTED, async (transaction) => {
    const result = await new sql.Request(transaction)
      .input("payload", sql.VarBinary(sql.MAX), bytes).input("sha256", sql.Char(64), digest)
      .input("head", sql.BigInt, head.sequence).input("from", sql.Int, LEDGER_AUTHORITATIVE).input("to", sql.Int, CHECKPOINT_AUTHORITATIVE)
      .query(`UPDATE procurement.[checkpoint] SET payload = @payload, sha256 = @sha256, version = version + 1,
          format_version = @to, updated_at = SYSUTCDATETIME() OUTPUT inserted.version
        WHERE id = 1 AND format_version = @from;
        IF @@ROWCOUNT <> 1 THROW 51010, 'The ledger store is not the system of record', 1;
        IF (SELECT MAX(sequence) FROM procurement.workspace_change) <> @head THROW 51001, 'Checkpoint conflict', 1;`);
    return {
      exported: true, ledger_sequence: head.sequence, ledger_sha256: head.sha256,
      checkpoint_version: Number(result.recordset[0]?.version), checkpoint_sha256: digest, bytes: bytes.length,
    };
  });
}

/** The application hash chain over every committed change, recomputed from the append-only table. */
export async function verifyLedgerChain(pool: sql.ConnectionPool) {
  const result = await pool.request().query<{
    sequence: string | number; previous_sha256: string; sha256: string; rows_sha256: string;
    schema_json: string | null; sequences_json: string; source: string | null;
  }>(`SELECT sequence, previous_sha256, sha256, rows_sha256, schema_json, sequences_json, source
    FROM procurement.workspace_change ORDER BY sequence`);
  const chain = verifyChain(result.recordset.map((row) => ({
    sequence: Number(row.sequence), previousSha256: row.previous_sha256, sha256: row.sha256, rowsSha256: row.rows_sha256,
    schema: row.schema_json, sequences: row.sequences_json, source: row.source,
  })));
  return { ...chain, head_sha256: result.recordset.at(-1)?.sha256 ?? null };
}
