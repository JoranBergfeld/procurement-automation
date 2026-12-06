import sql from "mssql";
import type { DatabaseSync } from "node:sqlite";
import {
  caseLedgerRepository, openCaseLedgerWorkspace, type CaseLedgerBackend, type CaseRetention, validateCaseId,
} from "./case-ledger.ts";
import {
  SHARED_CASE_PARTITION, casePartitionedTenders, syntheticPartitionRetention, type CasePartitions,
} from "./case-workspaces.ts";
import type { WorkspaceStore } from "./workspace.ts";
import { connectSql } from "./azure-sql.ts";
import { assertCaseLedgerSyntheticOnly } from "./case-retention-job.ts";
import { changeDigest, ledgerConflict, rowsDigest, type LedgerRead } from "./ledger-store.ts";

type Head = {
  sequence: number; sha256: string; sequences_json: string; committed_at: Date; schema_json: string | null;
};
type Key = {
  key_id: string; case_id: string; record_type: string; row_id: string; secret: Buffer; expires_at: Date | null;
};

/** Own each request's connection for the whole scoped batch; reset context on success and drop the pool on error. */
function scopedBatch(body: string, isolation = "SNAPSHOT", afterCommit = "") {
  return `SET XACT_ABORT ON; SET TRANSACTION ISOLATION LEVEL ${isolation};
    BEGIN TRY
      BEGIN TRANSACTION;
      IF DATABASEPROPERTYEX(DB_NAME(), 'Updateability') <> 'READ_WRITE'
        THROW 51021, 'Case key reads and retention require the current primary', 1;
      EXEC sys.sp_set_session_context @key=N'case_id', @value=@case;
      ${body}
      EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL;
      COMMIT;
      ${afterCommit}
    END TRY BEGIN CATCH
      IF @@TRANCOUNT > 0 ROLLBACK;
      EXEC sys.sp_set_session_context @key=N'case_id', @value=NULL;
      THROW;
    END CATCH;`;
}

/** Explicit synthetic opt-in; a partition must come from trusted routing, never from an unvalidated request header. */
export async function connectCaseLedgerRepository(
  env: NodeJS.ProcessEnv, caseId: string, retention?: CaseRetention,
) {
  assertCaseLedgerSyntheticOnly(env);
  validateCaseId(caseId);
  const pool = await connectSql(env);
  return caseLedgerRepository({ ...sqlCaseLedgerBackend(pool), close: () => pool.close() }, caseId, retention);
}

/**
 * The `azure-sql-case-ledger` storage mode: the shared workspace and every registered tender are separate encrypted
 * partitions on one pool. Tender partitions only get a retention schedule from the explicit synthetic setting.
 */
export async function connectCaseLedgerWorkspaces(env: NodeJS.ProcessEnv, initialize: (db: DatabaseSync) => void) {
  assertCaseLedgerSyntheticOnly(env);
  syntheticPartitionRetention(env, "TENDER-CHECK-SYNTHETIC");
  const pool = await connectSql(env);
  const backend = sqlCaseLedgerBackend(pool);
  const partitions: CasePartitions = {
    repository: (id) => caseLedgerRepository(backend, id, syntheticPartitionRetention(env, id)),
    shred: (id, rowIds) => backend.requestShred!(id, rowIds),
  };
  try {
    const shared = partitions.repository(SHARED_CASE_PARTITION);
    if (!(await shared.read(0)).head) {
      throw new Error("The shared case-ledger partition is empty; run the storage command in migrate-to-case-ledger mode first");
    }
    const store = await openCaseLedgerWorkspace(partitions.repository(SHARED_CASE_PARTITION), initialize);
    return {
      store: { ...store, async close() { try { await store.close(); } finally { await pool.close(); } } } satisfies WorkspaceStore,
      tenderWorkspaces: casePartitionedTenders(partitions, initialize),
      partitions,
      pool,
    };
  } catch (error) {
    await pool.close();
    throw error;
  }
}

export function sqlCaseLedgerBackend(pool: sql.ConnectionPool): CaseLedgerBackend {
  const execute = async <T>(work: () => Promise<T>) => {
    try {
      if (!pool.connected) await pool.connect();
      return await work();
    } catch (error) {
      // Cancellation can bypass T-SQL cleanup. Do not return a possibly scoped connection to another tenant.
      try { await pool.close(); } catch (closeError) {
        throw new AggregateError([error, closeError], "Case ledger request and pool cleanup failed");
      }
      throw error;
    }
  };
  const retainKeyIds = (now: string): Promise<string[]> => {
    if (!Number.isFinite(Date.parse(now))) return Promise.reject(new Error("Invalid retention clock"));
    return execute(async () => {
      const result = await pool.request().input("case", sql.NVarChar(128), null).input("now", sql.DateTime2, new Date(now))
        .query<{ key_id: string }>(scopedBatch(`
          IF COALESCE(IS_MEMBER(N'procurement_retention'),0) <> 1
            THROW 51023, 'Retention requires the dedicated retention role', 1;
          DECLARE @gone TABLE (key_id uniqueidentifier PRIMARY KEY);
          DELETE FROM procurement.case_data_key OUTPUT deleted.key_id INTO @gone WHERE expires_at<=@now
            OR key_id IN (SELECT key_id FROM procurement.case_key_shred);
          SELECT CONVERT(char(36), key_id) AS key_id FROM @gone;`, "SERIALIZABLE"));
      return result.recordset.map((row) => String(row.key_id).toLowerCase());
    });
  };
  return {
    shreddedKeyIds: () => sqlShreddedKeyIds(pool),
    read(caseId) {
      validateCaseId(caseId);
      return execute(async () => {
        const result = await pool.request().input("case", sql.NVarChar(128), caseId).query(scopedBatch(`
          SELECT TOP 1 sequence, sha256, sequences_json, committed_at,
            (SELECT TOP 1 schema_json FROM procurement.case_change WHERE case_id=@case AND schema_json IS NOT NULL
              ORDER BY sequence DESC) AS schema_json
          FROM procurement.case_change WHERE case_id=@case ORDER BY sequence DESC;
          SELECT row_id, record_type, ciphertext FROM procurement.case_row WHERE case_id=@case
            AND sequence >= COALESCE((SELECT MAX(sequence) FROM procurement.case_change
              WHERE case_id=@case AND schema_json IS NOT NULL),0);
          SELECT case_id, key_id, record_type, row_id, secret, expires_at FROM procurement.case_data_key WHERE case_id=@case;`));
        const sets = result.recordsets as unknown as [
          Head[], { row_id: string; record_type: string; ciphertext: string }[], Key[],
        ];
        const head = sets[0][0];
        const read: LedgerRead = {
          head: head ? {
            sequence: Number(head.sequence), sha256: head.sha256, sequences: head.sequences_json,
            committedAt: new Date(head.committed_at).toISOString(),
          } : null,
          full: true, schema: head?.schema_json ?? null,
          rows: sets[1].map((row) => ({ rowId: row.row_id, table: row.record_type, key: "", data: row.ciphertext })),
        };
        return { read, keys: sets[2].map((key) => ({
          id: key.key_id.toLowerCase(), caseId: key.case_id, recordType: key.record_type, rowId: key.row_id,
          secret: key.secret, expiresAt: key.expires_at ? new Date(key.expires_at).toISOString() : null,
        })) };
      });
    },
    append(caseId, change, keys, expectedKeys = []) {
      validateCaseId(caseId);
      if (keys.some((key) => key.caseId !== caseId) ||
          rowsDigest(change.rows) !== change.rowsSha256 || changeDigest(change) !== change.sha256) {
        return Promise.reject(new Error("Case ledger change partition or digest mismatch"));
      }
      return execute(async () => {
        try {
          const result = await pool.request()
            .input("case", sql.NVarChar(128), caseId)
            .input("sequence", sql.BigInt, change.sequence).input("previous", sql.Char(64), change.previousSha256)
            .input("sha256", sql.Char(64), change.sha256).input("rowsHash", sql.Char(64), change.rowsSha256)
            .input("schema", sql.NVarChar(sql.MAX), change.schema).input("sequences", sql.NVarChar(sql.MAX), change.sequences)
            .input("source", sql.NVarChar(400), change.source)
            .input("rows", sql.NVarChar(sql.MAX), JSON.stringify(change.rows))
            .input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys.map((key) => ({
              id: key.id, recordType: key.recordType, rowId: key.rowId,
              secret: key.secret.toString("hex"), expiresAt: key.expiresAt,
            }))))
            .input("expected", sql.NVarChar(sql.MAX), JSON.stringify(expectedKeys))
            .query(scopedBatch(`
              DECLARE @head bigint=0, @hash char(64)=REPLICATE('0',64);
              SELECT TOP 1 @head=sequence, @hash=sha256 FROM procurement.case_change WITH (UPDLOCK,HOLDLOCK)
                WHERE case_id=@case ORDER BY sequence DESC;
              IF @head+1<>@sequence OR @hash<>@previous THROW 51001, 'Checkpoint conflict', 1;
              DECLARE @live TABLE (id uniqueidentifier PRIMARY KEY);
              INSERT INTO @live SELECT key_id FROM procurement.case_data_key WITH (UPDLOCK,HOLDLOCK) WHERE case_id=@case;
              IF EXISTS (SELECT id FROM @live EXCEPT SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@expected))
                OR EXISTS (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@expected) EXCEPT SELECT id FROM @live)
                THROW 51022, 'Checkpoint conflict: case ledger retention state changed; retry the operation', 1;
              INSERT INTO procurement.case_data_key (case_id,key_id,record_type,row_id,secret,expires_at)
                SELECT @case,id,recordType,rowId,CONVERT(varbinary(32),secret,2),expiresAt FROM OPENJSON(@keys)
                WITH (id uniqueidentifier, recordType nvarchar(128), rowId char(64), secret varchar(64), expiresAt datetime2);
              INSERT INTO procurement.case_change (case_id,sequence,previous_sha256,sha256,rows_sha256,schema_json,sequences_json,source)
                VALUES (@case,@sequence,@previous,@sha256,@rowsHash,@schema,@sequences,@source);
              DECLARE @changed TABLE (rowId char(64) PRIMARY KEY, recordType nvarchar(128), ciphertext nvarchar(max));
              INSERT INTO @changed SELECT rowId,[table],[data] FROM OPENJSON(@rows)
                WITH (rowId char(64), [table] nvarchar(128), [data] nvarchar(max));
              UPDATE w SET record_type=c.recordType,ciphertext=c.ciphertext,sequence=@sequence
                FROM procurement.case_row w JOIN @changed c ON w.row_id=c.rowId WHERE w.case_id=@case;
              INSERT INTO procurement.case_row (case_id,row_id,record_type,ciphertext,sequence)
                SELECT @case,c.rowId,c.recordType,c.ciphertext,@sequence FROM @changed c
                WHERE NOT EXISTS (SELECT 1 FROM procurement.case_row w WHERE w.case_id=@case AND w.row_id=c.rowId);
              `, "SERIALIZABLE", "SELECT SYSUTCDATETIME() AS committed_at;"));
          return { committedAt: new Date(result.recordset[0].committed_at).toISOString() };
        } catch (error) {
          if (error instanceof sql.RequestError && error.number !== undefined && [51001, 2627, 2601].includes(error.number)) {
            throw ledgerConflict(change.sequence);
          }
          throw error;
        }
      });
    },
    async retain(now) {
      return (await retainKeyIds(now)).length;
    },
    retainKeyIds,
    requestShred(caseId, rowIds) {
      validateCaseId(caseId);
      if (rowIds.some((rowId) => !/^[0-9a-f]{64}$/.test(rowId))) return Promise.reject(new Error("Invalid ledger row id"));
      return execute(async () => {
        const result = await pool.request().input("case", sql.NVarChar(128), caseId)
          .input("rows", sql.NVarChar(sql.MAX), JSON.stringify(rowIds))
          .query(scopedBatch(`
            DECLARE @held TABLE (key_id uniqueidentifier PRIMARY KEY);
            INSERT INTO @held SELECT key_id FROM procurement.case_data_key
              WHERE case_id=@case AND row_id IN (SELECT CONVERT(char(64),value) FROM OPENJSON(@rows));
            INSERT INTO procurement.case_key_shred (case_id,key_id)
              SELECT @case,h.key_id FROM @held h WHERE NOT EXISTS (SELECT 1 FROM procurement.case_key_shred s
                WHERE s.case_id=@case AND s.key_id=h.key_id);
            SELECT COUNT(*) AS held FROM @held;`, "SERIALIZABLE"));
        return Number(result.recordset[0].held);
      });
    },
    expiredKeys(now) {
      return execute(() => sqlExpiredKeyCount(pool, now));
    },
    async close() {}, // The caller owns the pool; several independently scoped repositories may share it.
  };
}

/**
 * Due keys still visible to the retention identity. It reads only `expires_at` and needs no case context, so it also
 * runs on a read-only geo-secondary to confirm that the deletion has replicated there.
 */
export async function sqlExpiredKeyCount(pool: sql.ConnectionPool, now: string): Promise<number> {
  if (!Number.isFinite(Date.parse(now))) throw new Error("Invalid retention clock");
  const result = await pool.request().input("now", sql.DateTime2, new Date(now)).query<{ n: number }>(`
    IF COALESCE(IS_MEMBER(N'procurement_retention'),0) <> 1
      THROW 51023, 'Retention requires the dedicated retention role', 1;
    SELECT COUNT(key_id) AS n FROM procurement.case_data_key WHERE expires_at<=@now
      OR key_id IN (SELECT key_id FROM procurement.case_key_shred);`);
  return Number(result.recordset[0].n);
}

/**
 * How many of these case keys a copy still holds. On a geo-secondary it confirms that the keys the primary deleted are
 * gone there, without relying on that copy's shred markers, which can replicate after it is polled.
 */
export async function sqlHeldKeyCount(pool: sql.ConnectionPool, keyIds: string[]): Promise<number> {
  if (keyIds.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id))) {
    throw new Error("Invalid case key id");
  }
  if (keyIds.length === 0) return 0;
  const result = await pool.request().input("ids", sql.NVarChar(sql.MAX), JSON.stringify(keyIds)).query<{ n: number }>(`
    IF COALESCE(IS_MEMBER(N'procurement_retention'),0) <> 1
      THROW 51023, 'Retention requires the dedicated retention role', 1;
    SELECT COUNT(key_id) AS n FROM procurement.case_data_key
      WHERE key_id IN (SELECT CONVERT(uniqueidentifier, value) FROM OPENJSON(@ids));`);
  return Number(result.recordset[0].n);
}

/**
 * Every key the primary has marked for shredding and already deleted. Markers are never deleted (the runtime is denied
 * DELETE, retention may only read them), so this anchors confirmation on durable primary state, not on one run's output.
 */
export async function sqlShreddedKeyIds(pool: sql.ConnectionPool): Promise<string[]> {
  const result = await pool.request().query<{ key_id: string }>(`
    IF COALESCE(IS_MEMBER(N'procurement_retention'),0) <> 1
      THROW 51023, 'Retention requires the dedicated retention role', 1;
    SELECT DISTINCT CONVERT(char(36), s.key_id) AS key_id FROM procurement.case_key_shred s
      WHERE NOT EXISTS (SELECT 1 FROM procurement.case_data_key k WHERE k.key_id = s.key_id);`);
  return result.recordset.map((row) => String(row.key_id).toLowerCase());
}

/** What a connection currently reaches: its logical server and whether its database accepts writes. */
export async function sqlReplicaState(pool: sql.ConnectionPool): Promise<{ server: string; updateability: string }> {
  const result = await pool.request().query<{ server: string; updateability: string }>(`
    SELECT CAST(@@SERVERNAME AS nvarchar(128)) AS server,
      CAST(DATABASEPROPERTYEX(DB_NAME(), 'Updateability') AS nvarchar(32)) AS updateability;`);
  const row = result.recordset[0];
  return { server: String(row?.server ?? "").toLowerCase(), updateability: String(row?.updateability ?? "") };
}
