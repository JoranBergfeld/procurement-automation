// The inference call journal in Azure SQL (see call-journal-schema.ts), shared by every replica. Entries are sealed
// with a per-call key in procurement.inference_call_key; erasing that key (an UPDATE the runtime is already granted)
// leaves the append-only entries unreadable. Retention erases expired keys under the dedicated retention role.
import sql from "mssql";
import {
  CASE_FENCED, caseFenceDigest, journalCallId, journaledCall, journalKeyExpiryOf, journalStoreBinding, newJournalKey, NO_KEY_EXPIRY,
  PROCESS_INSTANCE, retentionClock, sealJournalEntry, type InferenceCallJournal, type JournalKeyExpiry,
} from "../agent-runtime/call-journal.ts";

const DUPLICATE_KEY = new Set([2627, 2601]);
const duplicate = (error: unknown) => DUPLICATE_KEY.has((error as { number?: number }).number ?? 0);
const ERASE = "secret = NULL, case_reference = NULL, erased_at = SYSUTCDATETIME()";
const RETENTION_ROLE = `IF COALESCE(IS_MEMBER(N'procurement_retention'),0) <> 1
  THROW 51023, 'Retention requires the dedicated retention role', 1;`;
const FENCED = 51029;
// Row-level security's block predicate refused the write: the call's key is not live for the bound case.
const BLOCKED = 33504;
// UPDLOCK + HOLDLOCK takes a key-range lock on the case's fence digest whether or not the row exists, so a begin and
// an eraseCase for the same case serialise on it: whichever locks first commits before the other reads the fence.
const FENCE_LOCK = "procurement.inference_call_case_fence WITH (UPDLOCK, HOLDLOCK) WHERE case_digest = @case_digest";

/**
 * Binds the session to @case_reference for one transaction, so row-level security exposes only that case's fence,
 * keys and journal entries (call_journal_fence_isolation, call_journal_case_isolation), and always unbinds it before
 * the pooled connection is reused.
 */
function caseBound(body: string, afterCommit = "") {
  return `SET XACT_ABORT ON;
    BEGIN TRY
      BEGIN TRANSACTION;
      EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=@case_reference;
      ${body}
      EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL;
      COMMIT;
      ${afterCommit}
    END TRY BEGIN CATCH
      IF @@TRANCOUNT > 0 ROLLBACK;
      EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL;
      THROW;
    END CATCH;`;
}

export function sqlCallJournal(
  pool: sql.ConnectionPool, instance = PROCESS_INSTANCE, keyExpiry: JournalKeyExpiry = NO_KEY_EXPIRY,
): InferenceCallJournal {
  return {
    instance,
    async begin(start) {
      const callId = journalCallId(start.callId), key = newJournalKey();
      const expiresAt = journalKeyExpiryOf(keyExpiry, start);
      const sealed = sealJournalEntry(key, callId, "started", { ...start, instance });
      try {
        await pool.request().input("call_id", sql.Char(36), callId).input("secret", sql.VarBinary(32), key)
          .input("case_reference", sql.NVarChar(256), start.caseReference)
          .input("case_digest", sql.VarBinary(32), caseFenceDigest(start.caseReference))
          .input("expires_at", sql.DateTime2, expiresAt === null ? null : new Date(expiresAt))
          .input("entry_json", sql.NVarChar(sql.MAX), sealed)
          .input("store_binding", sql.VarBinary(32), journalStoreBinding(key, callId, start.store))
          .query(caseBound(`
            IF EXISTS (SELECT 1 FROM ${FENCE_LOCK}) THROW ${FENCED}, '${CASE_FENCED}', 1;
            INSERT INTO procurement.inference_call_key (call_id, secret, case_reference, expires_at, store_binding)
              VALUES (@call_id, @secret, @case_reference, @expires_at, @store_binding);
            INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, 'started', @entry_json);`));
      } catch (error) {
        if ((error as { number?: number }).number === FENCED) throw new Error(CASE_FENCED, { cause: error });
        throw error;
      }
    },
    async settle({ callId, caseReference }, { outcome, ...rest }) {
      const found = await pool.request().input("call_id", sql.Char(36), journalCallId(callId))
        .input("case_reference", sql.NVarChar(256), caseReference)
        .query<{ secret: Buffer | null }>(`DECLARE @secret varbinary(32);
          ${caseBound(`SELECT @secret = secret FROM procurement.inference_call_key
            WHERE call_id = @call_id AND erased_at IS NULL;`, "SELECT @secret AS secret;")}`);
      const key = found.recordset[0]?.secret;
      if (!key) throw new Error("The journaled call's key is erased");
      try {
        // The block predicate refuses the entry if the key was erased since it was read, as for a shred.
        await pool.request().input("call_id", sql.Char(36), callId).input("event", sql.VarChar(16), outcome)
          .input("case_reference", sql.NVarChar(256), caseReference)
          .input("entry_json", sql.NVarChar(sql.MAX), sealJournalEntry(key, callId, outcome, rest))
          .query(caseBound(`IF NOT EXISTS (SELECT 1 FROM procurement.inference_call_journal WHERE call_id = @call_id AND event = @event)
            INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, @event, @entry_json);`));
      } catch (error) {
        if ((error as { number?: number }).number === BLOCKED) throw new Error("The journaled call's key is erased", { cause: error });
        if (!duplicate(error)) throw error;
      }
    },
    async open(caseReference, limit, after = "") {
      const result = await pool.request().input("limit", sql.Int, limit).input("after", sql.Char(36), after)
        .input("case_reference", sql.NVarChar(256), caseReference).query<{
        call_id: string; started: string; outcome_event: string | null; outcome: string | null; secret: Buffer;
        case_reference: string; store_binding: Buffer | null;
      }>(caseBound(`SELECT TOP (@limit) s.call_id, s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome,
          k.secret, k.case_reference, k.store_binding
        FROM procurement.inference_call_journal s
        JOIN procurement.inference_call_key k ON k.call_id = s.call_id AND k.erased_at IS NULL
          AND CONVERT(varbinary(512), k.case_reference) = CONVERT(varbinary(512), @case_reference)
        LEFT JOIN procurement.inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        WHERE s.event = 'started' AND s.call_id > @after AND NOT EXISTS (
          SELECT 1 FROM procurement.inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.call_id;`));
      return result.recordset.map((row) => journaledCall(row.call_id, row.started, row.outcome_event, row.outcome, row.secret,
        { caseReference: row.case_reference, storeBinding: row.store_binding }));
    },
    async reconciled(caseReference, callIds) {
      for (const callId of callIds) {
        try {
          // Bound to the case, so a call of another case is invisible here and is neither closed nor erased.
          await pool.request().input("call_id", sql.Char(36), journalCallId(callId))
            .input("case_reference", sql.NVarChar(256), caseReference).query(caseBound(`
            IF EXISTS (SELECT 1 FROM procurement.inference_call_key WHERE call_id = @call_id AND erased_at IS NULL)
            BEGIN
              IF NOT EXISTS (SELECT 1 FROM procurement.inference_call_journal WHERE call_id = @call_id AND event = 'reconciled')
                INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, 'reconciled', N'{}');
              UPDATE procurement.inference_call_key SET ${ERASE} WHERE call_id = @call_id AND erased_at IS NULL;
            END`));
        } catch (error) {
          if (!duplicate(error)) throw error;
        }
      }
      // Erases any key of the case a lost earlier pass left behind for an already reconciled call.
      await pool.request().input("case_reference", sql.NVarChar(256), caseReference)
        .query(caseBound(`UPDATE k SET ${ERASE} FROM procurement.inference_call_key k
        WHERE k.erased_at IS NULL AND EXISTS (SELECT 1 FROM procurement.inference_call_journal r
          WHERE r.call_id = k.call_id AND r.event = 'reconciled');`));
    },
    async eraseCase(caseReference) {
      const result = await pool.request().input("case_reference", sql.NVarChar(256), caseReference)
        .input("case_digest", sql.VarBinary(32), caseFenceDigest(caseReference))
        .query(`DECLARE @erased int;
          ${caseBound(`
          IF NOT EXISTS (SELECT 1 FROM ${FENCE_LOCK})
            INSERT INTO procurement.inference_call_case_fence (case_digest) VALUES (@case_digest);
          UPDATE procurement.inference_call_key SET ${ERASE} WHERE case_reference = @case_reference AND erased_at IS NULL;
          SET @erased = @@ROWCOUNT;`, "SELECT @erased AS erased;")}`);
      return Number(result.recordset[0].erased);
    },
    retainKeys: (now) => sqlRetainJournalKeys(pool, now),
    expiredKeys: (now) => sqlExpiredJournalKeyCount(pool, now),
    async close() { await pool.close(); },
  };
}

/**
 * Erases journal keys due at `now`; only the retention role may, and it needs no access to secrets or references.
 * Batches bound each transaction's locks and log, and the job runs to completion rather than stopping at a cap.
 */
export async function sqlRetainJournalKeys(pool: sql.ConnectionPool, now: string, batch = 5_000): Promise<number> {
  const at = new Date(retentionClock(now));
  let total = 0;
  for (;;) {
    const result = await pool.request().input("now", sql.DateTime2, at).input("batch", sql.Int, batch).query(`${RETENTION_ROLE}
      UPDATE TOP (@batch) procurement.inference_call_key SET ${ERASE} WHERE expires_at <= @now AND erased_at IS NULL;
      SELECT @@ROWCOUNT AS erased;`);
    const erased = Number(result.recordset[0].erased);
    total += erased;
    if (erased < batch) return total;
  }
}

/**
 * Journal keys erased so far, for any reason. Erasure is final (TR_inference_call_key_erasure_final), so a
 * geo-secondary whose count reaches the primary's has replayed every erasure the primary had made, including
 * shredded and reconciled keys that carry no expiry.
 */
export async function sqlErasedJournalKeyCount(pool: sql.ConnectionPool): Promise<number> {
  const result = await pool.request().query<{ n: number }>(`${RETENTION_ROLE}
    SELECT COUNT_BIG(call_id) AS n FROM procurement.inference_call_key WHERE erased_at IS NOT NULL;`);
  return Number(result.recordset[0].n);
}

/**
 * Journal keys due at `now` that are still readable. It reads only expiry and erasure times, so it also runs on a
 * read-only geo-secondary to confirm that erasure has replicated there.
 */
export async function sqlExpiredJournalKeyCount(pool: sql.ConnectionPool, now: string): Promise<number> {
  const result = await pool.request().input("now", sql.DateTime2, new Date(retentionClock(now))).query<{ n: number }>(`${RETENTION_ROLE}
    SELECT COUNT(call_id) AS n FROM procurement.inference_call_key WHERE expires_at <= @now AND erased_at IS NULL;`);
  return Number(result.recordset[0].n);
}
