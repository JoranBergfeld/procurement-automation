// The inference call journal in Azure SQL (see call-journal-schema.ts), shared by every replica. Entries are sealed
// with a per-call key in procurement.inference_call_key; erasing that key (an UPDATE the runtime is already granted)
// leaves the append-only entries unreadable.
import sql from "mssql";
import {
  journalCallId, journaledCall, newJournalKey, PROCESS_INSTANCE, sealJournalEntry, type InferenceCallJournal,
} from "../agent-runtime/call-journal.ts";

const DUPLICATE_KEY = new Set([2627, 2601]);
const duplicate = (error: unknown) => DUPLICATE_KEY.has((error as { number?: number }).number ?? 0);

export function sqlCallJournal(pool: sql.ConnectionPool, instance = PROCESS_INSTANCE): InferenceCallJournal {
  return {
    instance,
    async begin(start) {
      const callId = journalCallId(start.callId), key = newJournalKey();
      await pool.request().input("call_id", sql.Char(36), callId).input("secret", sql.VarBinary(32), key)
        .input("entry_json", sql.NVarChar(sql.MAX), sealJournalEntry(key, callId, "started", { ...start, instance }))
        .query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
          INSERT INTO procurement.inference_call_key (call_id, secret) VALUES (@call_id, @secret);
          INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, 'started', @entry_json);
          COMMIT;`);
    },
    async settle(callId, { outcome, ...rest }) {
      const found = await pool.request().input("call_id", sql.Char(36), journalCallId(callId))
        .query<{ secret: Buffer }>("SELECT secret FROM procurement.inference_call_key WHERE call_id = @call_id AND secret IS NOT NULL");
      const key = found.recordset[0]?.secret;
      if (!key) throw new Error("The journaled call's key is erased");
      try {
        await pool.request().input("call_id", sql.Char(36), callId).input("event", sql.VarChar(16), outcome)
          .input("entry_json", sql.NVarChar(sql.MAX), sealJournalEntry(key, callId, outcome, rest))
          .query("INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, @event, @entry_json)");
      } catch (error) {
        if (!duplicate(error)) throw error;
      }
    },
    async open(limit) {
      const result = await pool.request().input("limit", sql.Int, limit).query<{
        call_id: string; started: string; outcome_event: string | null; outcome: string | null; secret: Buffer | null;
      }>(`SELECT TOP (@limit) s.call_id, s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome, k.secret
        FROM procurement.inference_call_journal s
        LEFT JOIN procurement.inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        LEFT JOIN procurement.inference_call_key k ON k.call_id = s.call_id
        WHERE s.event = 'started' AND NOT EXISTS (
          SELECT 1 FROM procurement.inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.recorded_at, s.call_id`);
      return result.recordset.map((row) => journaledCall(row.call_id, row.started, row.outcome_event, row.outcome, row.secret));
    },
    async reconciled(callIds) {
      for (const callId of callIds) {
        try {
          await pool.request().input("call_id", sql.Char(36), journalCallId(callId)).query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
            UPDATE procurement.inference_call_key SET secret = NULL, erased_at = SYSUTCDATETIME()
              WHERE call_id = @call_id AND secret IS NOT NULL;
            IF NOT EXISTS (SELECT 1 FROM procurement.inference_call_journal WHERE call_id = @call_id AND event = 'reconciled')
              INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, 'reconciled', N'{}');
            COMMIT;`);
        } catch (error) {
          if (!duplicate(error)) throw error;
        }
      }
      // Erases any key a lost earlier pass left behind for an already reconciled call.
      await pool.request().query(`UPDATE k SET secret = NULL, erased_at = SYSUTCDATETIME() FROM procurement.inference_call_key k
        WHERE k.secret IS NOT NULL AND EXISTS (SELECT 1 FROM procurement.inference_call_journal r
          WHERE r.call_id = k.call_id AND r.event = 'reconciled')`);
    },
    async close() { await pool.close(); },
  };
}
