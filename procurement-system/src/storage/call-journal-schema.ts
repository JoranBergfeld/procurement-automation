// An append-only ledger table: each model call adds a started event before its request, an outcome event after it, and
// a reconciled event once the workspace records it.
export const callJournalSchema = `
CREATE TABLE procurement.inference_call_journal (
  call_id char(36) NOT NULL,
  event varchar(16) NOT NULL CONSTRAINT CK_inference_call_journal_event CHECK (event IN ('started', 'answered', 'failed', 'reconciled')),
  entry_json nvarchar(max) NOT NULL,
  recorded_at datetime2 NOT NULL CONSTRAINT DF_inference_call_journal_at DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_inference_call_journal PRIMARY KEY (call_id, event)
) WITH (LEDGER = ON (APPEND_ONLY = ON));
CREATE INDEX IX_inference_call_journal_event ON procurement.inference_call_journal (event, recorded_at);`;
