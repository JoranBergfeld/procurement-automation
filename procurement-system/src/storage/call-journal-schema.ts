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
// it (secret and case reference set to NULL) is how a reconciled, shredded, released or expired call's entries leave
// the case-retention boundary unreadable. The case reference lets a shred erase its case's keys, and the expiry lets
// retention erase them on the case-retention schedule without the reconciler.
export const callJournalKeySchema = `
CREATE TABLE procurement.inference_call_key (
  call_id char(36) NOT NULL CONSTRAINT PK_inference_call_key PRIMARY KEY,
  secret varbinary(32) NULL,
  case_reference nvarchar(256) NULL,
  created_at datetime2 NOT NULL CONSTRAINT DF_inference_call_key_at DEFAULT SYSUTCDATETIME(),
  expires_at datetime2 NULL,
  erased_at datetime2 NULL,
  CONSTRAINT CK_inference_call_key_secret CHECK (
    (secret IS NOT NULL AND DATALENGTH(secret) = 32 AND case_reference IS NOT NULL AND erased_at IS NULL)
    OR (secret IS NULL AND case_reference IS NULL AND erased_at IS NOT NULL))
);
CREATE INDEX IX_inference_call_key_case ON procurement.inference_call_key (case_reference) WHERE erased_at IS NULL;
CREATE INDEX IX_inference_call_key_expiry ON procurement.inference_call_key (expires_at)
  WHERE erased_at IS NULL AND expires_at IS NOT NULL;
-- Erasure is final: an erased row never regains a secret or reference, so the erased set only grows, which is what
-- lets retention confirm on a geo-secondary that every erasure (shred, reconciliation or expiry) has replicated.
EXEC(N'CREATE TRIGGER procurement.TR_inference_call_key_erasure_final ON procurement.inference_call_key AFTER UPDATE AS
BEGIN
  SET NOCOUNT ON;
  IF EXISTS (SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.call_id = d.call_id
    WHERE d.erased_at IS NOT NULL AND (i.call_id IS NULL OR i.erased_at IS NULL OR i.erased_at <> d.erased_at))
    THROW 51027, ''An erased inference call key cannot be restored'', 1;
END');
IF (SELECT ledger_type FROM sys.tables WHERE object_id = OBJECT_ID('procurement.inference_call_key')) <> 0
  THROW 51026, 'Inference call journal keys require a non-ledger table; a Ledger-only database is unsupported', 1;
-- A case's journal fence: once its keys are erased for a shred no call for it is journaled again. It holds a SHA-256
-- digest of the case reference, never the reference, and is permanent.
CREATE TABLE procurement.inference_call_case_fence (
  case_digest binary(32) NOT NULL CONSTRAINT PK_inference_call_case_fence PRIMARY KEY,
  fenced_at datetime2 NOT NULL CONSTRAINT DF_inference_call_case_fence_at DEFAULT SYSUTCDATETIME()
);
EXEC(N'CREATE TRIGGER procurement.TR_inference_call_case_fence_final ON procurement.inference_call_case_fence
  AFTER UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  IF EXISTS (SELECT 1 FROM deleted) THROW 51028, ''A case journal fence is permanent'', 1;
END');
-- Case-bound like the case ledger: a fence row is visible and insertable only while the session is bound to that
-- case's reference, so a runtime working on one case can neither list fenced cases nor fence another case.
EXEC(N'CREATE FUNCTION procurement_security.case_fence_access(@case_digest binary(32)) RETURNS TABLE WITH SCHEMABINDING AS
  RETURN SELECT 1 AS allowed
    WHERE @case_digest = HASHBYTES(''SHA2_256'', CONVERT(nvarchar(256), SESSION_CONTEXT(N''journal_case_reference'')));');
EXEC(N'CREATE SECURITY POLICY procurement.call_journal_fence_isolation
  ADD FILTER PREDICATE procurement_security.case_fence_access(case_digest) ON procurement.inference_call_case_fence,
  ADD BLOCK PREDICATE procurement_security.case_fence_access(case_digest) ON procurement.inference_call_case_fence AFTER INSERT
  WITH (STATE = ON, SCHEMABINDING = ON);');`;
