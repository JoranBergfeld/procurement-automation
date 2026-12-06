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


// Additive: one key per journaled call, in a mutable non-ledger table. New journal entries are sealed with it; erasing
// it (secret set to NULL) is how a reconciled or released call's entries leave the case-retention boundary unreadable.
export const callJournalKeySchema = `
CREATE TABLE procurement.inference_call_key (
  call_id char(36) NOT NULL CONSTRAINT PK_inference_call_key PRIMARY KEY,
  secret varbinary(32) NULL,
  created_at datetime2 NOT NULL CONSTRAINT DF_inference_call_key_at DEFAULT SYSUTCDATETIME(),
  erased_at datetime2 NULL,
  CONSTRAINT CK_inference_call_key_secret CHECK (
    (secret IS NOT NULL AND DATALENGTH(secret) = 32 AND erased_at IS NULL) OR (secret IS NULL AND erased_at IS NOT NULL))
);
IF (SELECT ledger_type FROM sys.tables WHERE object_id = OBJECT_ID('procurement.inference_call_key')) <> 0
  THROW 51026, 'Inference call journal keys require a non-ledger table; a Ledger-only database is unsupported', 1;`;
