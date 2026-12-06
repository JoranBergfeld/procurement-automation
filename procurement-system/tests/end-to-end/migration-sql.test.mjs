import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import sql from "mssql";
import { bootstrapGrants, retentionMembership } from "../../src/storage/bootstrap.ts";
import { migrateDatabase, migrations } from "../../src/storage/migrations.ts";
import {
  sqlCallJournal, sqlErasedJournalKeyCount, sqlExpiredJournalKeyCount, sqlRetainJournalKeys,
} from "../../src/storage/azure-sql-call-journal.ts";
import { caseFenceDigest } from "../../src/agent-runtime/call-journal.ts";

// Bootstrap's Entra users (WITH SID, TYPE = E) cannot exist on a local server, so the same grants are applied to a
// SQL-login migration user and a loginless runtime user; the migration then runs as that login alone.
const configured = Boolean(process.env.LEDGER_SQL_TEST_SERVER && process.env.LEDGER_SQL_TEST_PASSWORD);
test("the migration identity applies v3-v7 over an existing v2 database with only bootstrap's grants", {
  skip: !configured && "no SQL test server configured",
}, async () => {
  const name = `migration_${Date.now()}`;
  const login = `${name}_migration`;
  const password = `Synthetic!${randomBytes(24).toString("hex")}`;
  const config = (database, user = process.env.LEDGER_SQL_TEST_USER ?? "sa", secret = process.env.LEDGER_SQL_TEST_PASSWORD) => ({
    server: process.env.LEDGER_SQL_TEST_SERVER, port: Number(process.env.LEDGER_SQL_TEST_PORT ?? 1433),
    user, password: secret, database, options: { encrypt: true, trustServerCertificate: true }, pool: { max: 2 },
  });
  const master = await new sql.ConnectionPool(config("master")).connect();
  const pools = [];
  try {
    await master.request().batch(`CREATE DATABASE [${name}]; CREATE LOGIN [${login}] WITH PASSWORD = '${password}';
      CREATE LOGIN [${login}_runtime] WITH PASSWORD = '${password}';`);
    const admin = await new sql.ConnectionPool(config(name)).connect();
    pools.push(admin);
    const [bootstrap, v1, v2] = migrations;
    await admin.request().batch(bootstrap.sql);
    await admin.request().input("checksum", sql.Char(64), bootstrap.checksum).query(`
      INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
      VALUES (0, @checksum, USER_NAME(), SYSUTCDATETIME(), 'bootstrap');`);
    await admin.request().batch(`CREATE USER procurement_runtime FOR LOGIN [${login}_runtime];
      CREATE USER procurement_migration FOR LOGIN [${login}];${bootstrapGrants}`);

    const migration = await new sql.ConnectionPool(config(name, login, password)).connect();
    pools.push(migration);
    // The test environment's state: v1 and v2 applied earlier by the same identity.
    for (const earlier of [v1, v2]) {
      await migration.request().batch(earlier.sql);
      await migration.request().input("version", sql.Int, earlier.version).input("checksum", sql.Char(64), earlier.checksum)
        .query(`INSERT INTO procurement.schema_migrations (version, checksum, applied_by, applied_at, image)
          VALUES (@version, @checksum, USER_NAME(), SYSUTCDATETIME(), 'earlier')`);
    }

    assert.deepEqual((await migrateDatabase(migration, "image")).applied, [3, 4, 5, 6, 7]);
    assert.deepEqual((await migrateDatabase(migration, "image")).applied, []);
    const policy = await admin.request().query(`SELECT is_enabled, is_schema_bound FROM sys.security_policies
      WHERE object_id = OBJECT_ID('procurement.case_isolation')`);
    assert.deepEqual({ ...policy.recordset[0] }, { is_enabled: true, is_schema_bound: true });
    await admin.request().batch(bootstrapGrants);
    // Promotion reruns bootstrap: with a retention identity configured, its membership is applied again.
    await admin.request().batch("CREATE USER procurement_retention_job WITHOUT LOGIN;");
    for (let run = 0; run < 2; run += 1) await admin.request().batch(`${bootstrapGrants}${retentionMembership}`);
    const members = await admin.request().query(`SELECT USER_NAME(member_principal_id) AS member FROM sys.database_role_members
      WHERE role_principal_id = DATABASE_PRINCIPAL_ID('procurement_retention')`);
    assert.deepEqual(members.recordset.map((row) => row.member), ["procurement_retention_job"]);
    await assert.rejects(migration.request().query("SELECT COUNT(*) FROM procurement.[checkpoint]"), /SELECT permission was denied/);
    await assert.rejects(migration.request().query("SELECT COUNT(*) FROM procurement.case_data_key"), /SELECT permission was denied/);
    // Rerunning bootstrap after v5 lets retention read only key ids of shred requests, and the runtime cannot withdraw one.
    const shredGrants = await admin.request().query(`SELECT USER_NAME(p.grantee_principal_id) AS principal, p.permission_name AS permission,
        p.state_desc AS state, COL_NAME(p.major_id, p.minor_id) AS column_name FROM sys.database_permissions p
      WHERE p.major_id = OBJECT_ID('procurement.case_key_shred') ORDER BY principal, permission`);
    assert.deepEqual(shredGrants.recordset.map((row) => ({ ...row })), [
      { principal: "procurement_retention", permission: "SELECT", state: "GRANT", column_name: "key_id" },
      { principal: "procurement_runtime", permission: "DELETE", state: "DENY", column_name: null },
      { principal: "procurement_runtime", permission: "UPDATE", state: "DENY", column_name: null },
    ]);

    // v6: journal entries are sealed, and reconciling a call erases its key with the runtime's existing UPDATE grant.
    const runtimeCan = await admin.request().query(`EXECUTE AS USER = 'procurement_runtime';
      SELECT HAS_PERMS_BY_NAME('procurement.inference_call_key', 'OBJECT', 'UPDATE', 'secret', 'COLUMN') AS can_erase,
        HAS_PERMS_BY_NAME('procurement.inference_call_key', 'OBJECT', 'UPDATE', 'expires_at', 'COLUMN') AS can_move_expiry,
        HAS_PERMS_BY_NAME('procurement.inference_call_key', 'OBJECT', 'DELETE') AS can_delete; REVERT;`);
    assert.deepEqual({ ...runtimeCan.recordset[0] }, { can_erase: 1, can_move_expiry: 0, can_delete: 0 });
    // The journal runs as the runtime principal, so its lock and query paths are proven under bootstrap's grants alone.
    const runtime = await new sql.ConnectionPool(config(name, `${login}_runtime`, password)).connect();
    pools.push(runtime);
    const journal = sqlCallJournal(runtime, "sql-test");
    const callId = "3f0c8a52-7e43-4b1d-9a2e-5c6d7e8f9a01";
    await journal.begin({ callId, runId: "run", caseReference: "SQL-SEALED-CASE-4410", agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: new Date().toISOString() });
    await journal.settle({ callId, caseReference: "SQL-SEALED-CASE-4410" }, { outcome: "answered", servedModel: "served", usage: { inputTokens: 1, outputTokens: 2 }, completedAt: new Date().toISOString() });
    const [open] = await journal.open("SQL-SEALED-CASE-4410", 10);
    assert.equal(open.caseReference, "SQL-SEALED-CASE-4410");
    assert.equal(open.outcome.servedModel, "served");
    // Case isolation hides journal keys and entries even from the database owner; inspection lifts it for one batch.
    const unfiltered = (text) => admin.request().query(`ALTER SECURITY POLICY procurement.call_journal_case_isolation WITH (STATE = OFF);
      ALTER SECURITY POLICY procurement.call_journal_entry_isolation WITH (STATE = OFF);
      BEGIN TRY ${text}; END TRY BEGIN CATCH
        ALTER SECURITY POLICY procurement.call_journal_case_isolation WITH (STATE = ON);
        ALTER SECURITY POLICY procurement.call_journal_entry_isolation WITH (STATE = ON); THROW; END CATCH;
      ALTER SECURITY POLICY procurement.call_journal_case_isolation WITH (STATE = ON);
      ALTER SECURITY POLICY procurement.call_journal_entry_isolation WITH (STATE = ON);`);
    const stored = await unfiltered("SELECT entry_json FROM procurement.inference_call_journal");
    assert.ok(stored.recordset.length >= 2, "started and outcome entries are stored");
    assert.ok(stored.recordset.every((row) => !row.entry_json.includes("SQL-SEALED-CASE-4410")), "no plaintext case reference");
    await journal.reconciled("SQL-SEALED-CASE-4410", [callId]);
    assert.deepEqual(await journal.open("SQL-SEALED-CASE-4410", 10), []);
    const key = await unfiltered("SELECT secret, erased_at FROM procurement.inference_call_key");
    assert.equal(key.recordset[0].secret, null);
    assert.ok(key.recordset[0].erased_at);
    await assert.rejects(journal.settle({ callId, caseReference: "SQL-SEALED-CASE-4410" }, { outcome: "failed", servedModel: null, usage: null, completedAt: new Date().toISOString() }), /erased/);

    // Erasure is final, even for an identity that may update the key table.
    await assert.rejects(unfiltered(`UPDATE procurement.inference_call_key
      SET secret = CRYPT_GEN_RANDOM(32), case_reference = N'SQL-SEALED-CASE-4410', erased_at = NULL`), /cannot be restored/);
    // The runtime erases keys but cannot move an expiry.
    await assert.rejects(admin.request().batch(`EXECUTE AS USER = 'procurement_runtime';
      BEGIN TRY UPDATE procurement.inference_call_key SET expires_at = '2999-01-01'; END TRY
      BEGIN CATCH REVERT; THROW; END CATCH; REVERT;`), /UPDATE permission was denied/);

    // Retention erases due keys in batches, counts erasures, and refuses any other identity.
    await master.request().batch(`CREATE LOGIN [${login}_retention] WITH PASSWORD = '${password}';`);
    await admin.request().batch(`CREATE USER retention_job FOR LOGIN [${login}_retention];
      ALTER ROLE procurement_retention ADD MEMBER retention_job;`);
    const retention = await new sql.ConnectionPool(config(name, `${login}_retention`, password)).connect();
    pools.push(retention);
    const past = "2026-01-01T00:00:00.000Z", due = "2026-01-02T00:00:00.000Z";
    const expiring = sqlCallJournal(runtime, "sql-test", () => past);
    const begin = (id, caseReference) => expiring.begin({ callId: id, runId: "run", caseReference, agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past });
    for (const id of ["00000000-0000-4000-8000-000000000001", "00000000-0000-4000-8000-000000000002", "00000000-0000-4000-8000-000000000003"]) {
      await begin(id, "SQL-EXPIRING-CASE");
    }
    await sqlCallJournal(runtime, "sql-test").begin({ callId: "00000000-0000-4000-8000-000000000004", runId: "run",
      caseReference: "SQL-SHREDDED-CASE", agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past });
    await assert.rejects(sqlRetainJournalKeys(migration, due), /dedicated retention role/);
    assert.equal(await sqlExpiredJournalKeyCount(retention, due), 3);
    assert.equal(await sqlRetainJournalKeys(retention, due, 2), 3, "every due key is erased across batches");
    assert.equal(await sqlExpiredJournalKeyCount(retention, due), 0);
    assert.equal(await journal.eraseCase("SQL-SHREDDED-CASE"), 1);
    assert.equal(await sqlErasedJournalKeyCount(retention), 5);
    const left = await unfiltered("SELECT COUNT(*) AS n FROM procurement.inference_call_key WHERE secret IS NOT NULL OR case_reference IS NOT NULL");
    assert.equal(left.recordset[0].n, 0, "no secret or case reference survives erasure");
    await assert.rejects(retention.request().query("SELECT case_reference FROM procurement.inference_call_key"), /SELECT permission was denied/);
    await assert.rejects(retention.request().query("SELECT secret FROM procurement.inference_call_key"), /SELECT permission was denied/);

    // The case fence: a begin in flight when a shred erases the case's keys either commits first and is erased, or
    // waits for the erasure and is refused. A second connection holds each side's transaction open mid-flight.
    const holder = await new sql.ConnectionPool(config(name, `${login}_runtime`, password)).connect();
    pools.push(holder);
    const settled = (promise) => Promise.race([promise.then(() => true, () => true), new Promise((resolve) => setTimeout(() => resolve(false), 750))]);
    const fenceLock = "SELECT 1 FROM procurement.inference_call_case_fence WITH (UPDLOCK, HOLDLOCK) WHERE case_digest = @d";
    const bindCase = (reference) => `EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=N'${reference}';`;
    const inFlightBegin = new sql.Transaction(holder);
    await inFlightBegin.begin();
    await new sql.Request(inFlightBegin).input("d", sql.VarBinary(32), caseFenceDigest("SQL-RACE-CASE-A")).query(`${bindCase("SQL-RACE-CASE-A")}
      ${fenceLock};
      INSERT INTO procurement.inference_call_key (call_id, secret, case_reference)
      VALUES ('00000000-0000-4000-8000-00000000000a', CRYPT_GEN_RANDOM(32), N'SQL-RACE-CASE-A');`);
    const eraseA = journal.eraseCase("SQL-RACE-CASE-A");
    assert.equal(await settled(eraseA), false, "the erasure waits for the in-flight begin");
    await inFlightBegin.commit();
    assert.equal(await eraseA, 1, "the begin that committed first is erased with its case");

    const inFlightErase = new sql.Transaction(holder);
    await inFlightErase.begin();
    await new sql.Request(inFlightErase).input("d", sql.VarBinary(32), caseFenceDigest("SQL-RACE-CASE-B"))
      .query(`${bindCase("SQL-RACE-CASE-B")} ${fenceLock}; INSERT INTO procurement.inference_call_case_fence (case_digest) VALUES (@d);`);
    const beginB = sqlCallJournal(runtime, "sql-test").begin({ callId: "00000000-0000-4000-8000-00000000000b", runId: "run",
      caseReference: "SQL-RACE-CASE-B", agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past });
    assert.equal(await settled(beginB), false, "the begin waits for the in-flight erasure");
    await inFlightErase.commit();
    await assert.rejects(beginB, /shredded/, "the begin that reads the committed fence is refused");
    const raced = await unfiltered(`SELECT
      (SELECT COUNT(*) FROM procurement.inference_call_key WHERE case_reference IN (N'SQL-RACE-CASE-A', N'SQL-RACE-CASE-B')) AS readable,
      (SELECT COUNT(*) FROM procurement.inference_call_journal WHERE call_id = '00000000-0000-4000-8000-00000000000b') AS entries`);
    assert.deepEqual({ ...raced.recordset[0] }, { readable: 0, entries: 0 });
    // Fences are permanent, the runtime may only add them, and they hold digests rather than case references.
    await assert.rejects(admin.request().batch(`BEGIN TRY ${bindCase("SQL-RACE-CASE-B")}
        DELETE FROM procurement.inference_call_case_fence;
      END TRY BEGIN CATCH EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL; THROW; END CATCH`), /permanent/);
    const fenceCan = await admin.request().query(`EXECUTE AS USER = 'procurement_runtime';
      SELECT HAS_PERMS_BY_NAME('procurement.inference_call_case_fence', 'OBJECT', 'INSERT') AS can_fence,
        HAS_PERMS_BY_NAME('procurement.inference_call_case_fence', 'OBJECT', 'DELETE') AS can_unfence,
        HAS_PERMS_BY_NAME('procurement.inference_call_case_fence', 'OBJECT', 'UPDATE') AS can_alter; REVERT;`);
    assert.deepEqual({ ...fenceCan.recordset[0] }, { can_fence: 1, can_unfence: 0, can_alter: 0 });

    // Cross-case denial, as the runtime principal: the fence is visible and insertable only for the bound case.
    const fenced = await admin.request().query(`SELECT SUM(rows) AS n FROM sys.partitions
      WHERE object_id = OBJECT_ID('procurement.inference_call_case_fence') AND index_id IN (0, 1)`);
    assert.equal(Number(fenced.recordset[0].n), 3, "three cases are fenced");
    const single = await new sql.ConnectionPool({ ...config(name, `${login}_runtime`, password), pool: { max: 1 } }).connect();
    pools.push(single);
    const visible = async (bound) => Number((await single.request().batch(`${bound ? bindCase(bound) : ""}
      SELECT COUNT(*) AS n FROM procurement.inference_call_case_fence;
      EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL;`)).recordset[0].n);
    assert.equal(await visible(null), 0, "an unbound runtime cannot list fenced cases");
    assert.equal(await visible("SQL-RACE-CASE-A"), 1, "a runtime bound to case A sees only case A's fence");
    assert.equal(await visible("SQL-UNFENCED-CASE"), 0, "a runtime bound to an unfenced case sees no fence");
    const fenceAs = (bound, target) => single.request().input("d", sql.VarBinary(32), caseFenceDigest(target)).query(`BEGIN TRY
        ${bound ? bindCase(bound) : ""} INSERT INTO procurement.inference_call_case_fence (case_digest) VALUES (@d);
        EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL;
      END TRY BEGIN CATCH EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL; THROW; END CATCH`);
    await assert.rejects(fenceAs("SQL-RACE-CASE-A", "SQL-VICTIM-CASE"), /block predicate/, "case A cannot fence case B");
    await assert.rejects(fenceAs(null, "SQL-VICTIM-CASE"), /block predicate/, "an unbound runtime cannot fence any case");
    await sqlCallJournal(single, "sql-test").begin({ callId: "00000000-0000-4000-8000-00000000000c", runId: "run",
      caseReference: "SQL-VICTIM-CASE", agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past });
    await assert.rejects(sqlCallJournal(single, "sql-test").begin({ callId: "00000000-0000-4000-8000-00000000000d", runId: "run",
      caseReference: "SQL-RACE-CASE-A", agentId: "a", agentVersion: "a@1",
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past }), /shredded/);
    const unbound = await single.request().query("SELECT CONVERT(nvarchar(256), SESSION_CONTEXT(N'journal_case_reference')) AS bound");
    assert.equal(unbound.recordset[0].bound, null, "journal operations unbind the case, even after a refusal");

    // v7: journal entries and keys are isolated by case for the runtime principal, as the fence is.
    const isolation = await admin.request().query(`SELECT name, is_enabled, is_schema_bound FROM sys.security_policies
      WHERE name IN ('call_journal_case_isolation', 'call_journal_entry_isolation') ORDER BY name`);
    // The entry policy's predicate reads the key table, so it is checked per query rather than schema-bound.
    assert.deepEqual(isolation.recordset.map((row) => ({ ...row })), [
      { name: "call_journal_case_isolation", is_enabled: true, is_schema_bound: true },
      { name: "call_journal_entry_isolation", is_enabled: true, is_schema_bound: false },
    ]);
    await assert.rejects(migration.request().query("SELECT secret FROM procurement.inference_call_key"), /SELECT permission was denied/, "the migration identity never reads key secrets");
    const MINE = "SQL-ISOLATED-CASE-X", THEIRS = "SQL-ISOLATED-CASE-Y";
    const isolatedCall = "00000000-0000-4000-8000-0000000000e1";
    const isolatedJournal = sqlCallJournal(single, "sql-test");
    await isolatedJournal.begin({ callId: isolatedCall, runId: "run", caseReference: MINE, agentId: "a", agentVersion: "a@1",
      store: { kind: "shared" },
      model: { provider: "fake", deployment: "d", modelName: "m", modelVersion: "1", endpointHost: "fake.invalid" }, startedAt: past });
    const asRuntime = (bound, statement) => single.request().batch(`BEGIN TRY ${bound ? bindCase(bound) : ""} ${statement};
        EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL;
      END TRY BEGIN CATCH EXEC sys.sp_set_session_context @key=N'journal_case_reference', @value=NULL; THROW; END CATCH`);
    const seen = async (bound) => {
      const result = await asRuntime(bound, `SELECT
        (SELECT COUNT(*) FROM procurement.inference_call_key WHERE call_id = '${isolatedCall}') AS keys,
        (SELECT COUNT(*) FROM procurement.inference_call_journal WHERE call_id = '${isolatedCall}') AS entries`);
      return { ...result.recordset[0] };
    };
    assert.deepEqual(await seen(MINE), { keys: 1, entries: 1 }, "the bound case sees its own key and entry");
    assert.deepEqual(await seen(THEIRS), { keys: 0, entries: 0 }, "another case sees neither");
    assert.deepEqual(await seen(null), { keys: 0, entries: 0 }, "an unbound runtime sees neither");
    const located = await isolatedJournal.open(MINE, 10);
    assert.deepEqual(located.map((call) => [call.callId, call.store]), [[isolatedCall, { kind: "shared" }]], "the store binding authenticates");
    assert.deepEqual(await isolatedJournal.open(THEIRS, 10), []);
    await assert.rejects(isolatedJournal.settle({ callId: isolatedCall, caseReference: THEIRS },
      { outcome: "answered", servedModel: "s", usage: null, completedAt: new Date().toISOString() }), /erased/);
    await isolatedJournal.reconciled(THEIRS, [isolatedCall]);
    assert.deepEqual((await isolatedJournal.open(MINE, 10)).map((call) => call.callId), [isolatedCall], "another case cannot close it");
    // Writes are bound too: a runtime bound to another case cannot add a key or an entry for this case's call.
    await assert.rejects(asRuntime(THEIRS, `INSERT INTO procurement.inference_call_key (call_id, secret, case_reference)
      VALUES ('00000000-0000-4000-8000-0000000000e2', CRYPT_GEN_RANDOM(32), N'${MINE}')`), /block predicate/);
    await assert.rejects(asRuntime(null, `INSERT INTO procurement.inference_call_key (call_id, secret, case_reference)
      VALUES ('00000000-0000-4000-8000-0000000000e3', CRYPT_GEN_RANDOM(32), N'${MINE}')`), /block predicate/);
    await assert.rejects(asRuntime(THEIRS, `INSERT INTO procurement.inference_call_journal (call_id, event, entry_json)
      VALUES ('${isolatedCall}', 'answered', N'{}')`), /block predicate/);
    await assert.rejects(asRuntime(THEIRS, `UPDATE procurement.inference_call_key SET ${"secret = NULL, case_reference = NULL, erased_at = SYSUTCDATETIME()"}
      WHERE call_id = '${isolatedCall}'; IF @@ROWCOUNT = 0 THROW 50000, 'no row erased', 1`), /no row erased/, "nor erase its key");
    // A live key's case and store binding are fixed, even for the case it belongs to.
    await assert.rejects(asRuntime(MINE, `UPDATE procurement.inference_call_key SET case_reference = N'${THEIRS}'
      WHERE call_id = '${isolatedCall}'`), /block predicate/);
    await assert.rejects(asRuntime(MINE, `UPDATE procurement.inference_call_key SET store_binding = CRYPT_GEN_RANDOM(32)
      WHERE call_id = '${isolatedCall}'`), /cannot change its case, secret or store binding/);
    await isolatedJournal.reconciled(MINE, [isolatedCall]);
    assert.deepEqual(await isolatedJournal.open(MINE, 10), []);
    assert.deepEqual(await seen(MINE), { keys: 0, entries: 0 }, "once reconciled, the call belongs to no case");
  } finally {
    for (const pool of pools) await pool.close();
    await master.request().batch(`IF DB_ID('${name}') IS NOT NULL BEGIN
      ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END;
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}') DROP LOGIN [${login}];
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}_retention') DROP LOGIN [${login}_retention];
      IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name='${login}_runtime') DROP LOGIN [${login}_runtime];`);
    await master.close();
  }
});
