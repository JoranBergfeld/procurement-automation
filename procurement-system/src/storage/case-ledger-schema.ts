// Separate additive tables: the legacy synthetic ledger has no verified case ownership and cannot be relabelled.
export const caseLedgerSchema = `
CREATE TABLE procurement.case_change (
  case_id nvarchar(128) NOT NULL, sequence bigint NOT NULL,
  previous_sha256 char(64) NOT NULL, sha256 char(64) NOT NULL, rows_sha256 char(64) NOT NULL,
  schema_json nvarchar(max) NULL, sequences_json nvarchar(max) NOT NULL, source nvarchar(400) NULL,
  committed_at datetime2 NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_case_change PRIMARY KEY (case_id, sequence)
) WITH (LEDGER = ON (APPEND_ONLY = ON));
CREATE TABLE procurement.case_row (
  case_id nvarchar(128) NOT NULL, row_id char(64) NOT NULL, record_type nvarchar(128) NOT NULL,
  ciphertext nvarchar(max) NOT NULL, sequence bigint NOT NULL,
  CONSTRAINT PK_case_row PRIMARY KEY (case_id, row_id)
) WITH (SYSTEM_VERSIONING = ON (HISTORY_TABLE = procurement.case_row_history), LEDGER = ON);
CREATE TABLE procurement.case_data_key (
  case_id nvarchar(128) NOT NULL, key_id uniqueidentifier NOT NULL,
  record_type nvarchar(128) NOT NULL, row_id char(64) NOT NULL, secret varbinary(32) NOT NULL,
  expires_at datetime2 NULL, CONSTRAINT PK_case_data_key PRIMARY KEY (case_id, key_id),
  CONSTRAINT CK_case_data_key_length CHECK (DATALENGTH(secret) = 32)
);
IF (SELECT ledger_type FROM sys.tables WHERE object_id = OBJECT_ID('procurement.case_data_key')) <> 0
  THROW 51020, 'Retention keys require a non-ledger table; a Ledger-only database is unsupported', 1;
CREATE INDEX IX_case_data_key_expiry ON procurement.case_data_key (expires_at) WHERE expires_at IS NOT NULL;
-- Predicate functions live in a schema the migration identity owns: binding a security policy needs SELECT and
-- REFERENCES on them, which it could not otherwise hold without SELECT on the whole data schema.
IF SCHEMA_ID('procurement_security') IS NULL
  THROW 51025, 'Rerun the administrator bootstrap to create the procurement_security schema', 1;
EXEC(N'CREATE FUNCTION procurement_security.case_access(@case_id nvarchar(128)) RETURNS TABLE WITH SCHEMABINDING AS
  RETURN SELECT 1 AS allowed WHERE @case_id = CONVERT(nvarchar(128), SESSION_CONTEXT(N''case_id''));');
EXEC(N'CREATE FUNCTION procurement_security.case_key_access(@case_id nvarchar(128)) RETURNS TABLE WITH SCHEMABINDING AS
  RETURN SELECT 1 AS allowed WHERE @case_id = CONVERT(nvarchar(128), SESSION_CONTEXT(N''case_id''))
    OR IS_MEMBER(N''procurement_retention'') = 1;');
EXEC(N'CREATE SECURITY POLICY procurement.case_isolation
  ADD FILTER PREDICATE procurement_security.case_access(case_id) ON procurement.case_change,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_change AFTER INSERT,
  ADD FILTER PREDICATE procurement_security.case_access(case_id) ON procurement.case_row,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_row AFTER INSERT,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_row AFTER UPDATE,
  ADD FILTER PREDICATE procurement_security.case_access(case_id) ON procurement.case_row_history,
  ADD FILTER PREDICATE procurement_security.case_key_access(case_id) ON procurement.case_data_key,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_data_key AFTER INSERT,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_data_key AFTER UPDATE
  WITH (STATE = ON, SCHEMABINDING = ON);');`;

// Additive: the runtime may only request that a key be shredded; the retention identity deletes requested keys with
// expired ones. A request names the key, so the retention identity needs no read access to case ids or row ids.
export const caseKeyShredSchema = `
CREATE TABLE procurement.case_key_shred (
  case_id nvarchar(128) NOT NULL, key_id uniqueidentifier NOT NULL,
  requested_at datetime2 NOT NULL CONSTRAINT DF_case_key_shred_at DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_case_key_shred PRIMARY KEY (case_id, key_id)
);
CREATE INDEX IX_case_key_shred_key ON procurement.case_key_shred (key_id);
CREATE INDEX IX_case_data_key_key ON procurement.case_data_key (key_id);
EXEC(N'ALTER SECURITY POLICY procurement.case_isolation
  ADD FILTER PREDICATE procurement_security.case_key_access(case_id) ON procurement.case_key_shred,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_key_shred AFTER INSERT,
  ADD BLOCK PREDICATE procurement_security.case_access(case_id) ON procurement.case_key_shred AFTER UPDATE;');`;
