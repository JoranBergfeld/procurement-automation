// The inference call journal in Azure SQL (see call-journal-schema.ts), shared by every replica.
import sql from "mssql";
import { journalCallId, journaledCall, PROCESS_INSTANCE, type InferenceCallJournal, type JournalEvent } from "../agent-runtime/call-journal.ts";

const DUPLICATE_KEY = new Set([2627, 2601]);
const duplicate = (error: unknown) => DUPLICATE_KEY.has((error as { number?: number }).number ?? 0);

export function sqlCallJournal(pool: sql.ConnectionPool, instance = PROCESS_INSTANCE): InferenceCallJournal {
  const write = async (callId: string, event: JournalEvent, entry: unknown, tolerateDuplicate: boolean) => {
    try {
      await pool.request().input("call_id", sql.Char(36), journalCallId(callId)).input("event", sql.VarChar(16), event)
        .input("entry_json", sql.NVarChar(sql.MAX), JSON.stringify(entry))
        .query("INSERT INTO procurement.inference_call_journal (call_id, event, entry_json) VALUES (@call_id, @event, @entry_json)");
    } catch (error) {
      if (!(tolerateDuplicate && duplicate(error))) throw error;
    }
  };
  return {
    instance,
    async begin(start) { await write(start.callId, "started", { ...start, instance }, false); },
    async settle(callId, { outcome, ...rest }) { await write(callId, outcome, rest, true); },
    async open(limit) {
      const result = await pool.request().input("limit", sql.Int, limit).query<{ started: string; outcome_event: string | null; outcome: string | null }>(
        `SELECT TOP (@limit) s.entry_json AS started, o.event AS outcome_event, o.entry_json AS outcome
        FROM procurement.inference_call_journal s
        LEFT JOIN procurement.inference_call_journal o ON o.call_id = s.call_id AND o.event IN ('answered', 'failed')
        WHERE s.event = 'started' AND NOT EXISTS (
          SELECT 1 FROM procurement.inference_call_journal r WHERE r.call_id = s.call_id AND r.event = 'reconciled')
        ORDER BY s.recorded_at, s.call_id`);
      return result.recordset.map((row) => journaledCall(row.started, row.outcome_event, row.outcome));
    },
    async reconciled(callIds) { for (const callId of callIds) await write(callId, "reconciled", {}, true); },
    async close() { await pool.close(); },
  };
}
