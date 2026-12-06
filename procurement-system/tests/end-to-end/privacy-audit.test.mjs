import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import {
  applyPrivacyRetention, beginPrivacyAccess, finishPrivacyAccess, initPrivacyAudit, resolvePrivacyAuditPolicy,
} from "../../src/identity/privacy-audit.ts";

const key = "a1".repeat(32);
const policy = () => resolvePrivacyAuditPolicy({ PRIVACY_AUDIT_ENABLED: "true", PRIVACY_AUDIT_HMAC_KEY: key });
const session = {
  oid: "aaaaaaaa-0000-4000-8000-000000000001",
  principal: "fictional-officer",
  role: "Procurement.Officer",
  idHash: "session-secret",
};

function database() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE auth_sessions (expires_at TEXT NOT NULL)");
  initPrivacyAudit(db);
  return db;
}

test("privacy audit is opt-in and rejects invalid retention, hold and pseudonymisation settings", () => {
  assert.equal(resolvePrivacyAuditPolicy({}), undefined);
  assert.equal(policy().retentionDays, 180);
  for (const override of [
    { PRIVACY_AUDIT_ENABLED: "TRUE" },
    { PRIVACY_AUDIT_HMAC_KEY: "" },
    { PRIVACY_AUDIT_HMAC_KEY: "not-a-key" },
    { PRIVACY_AUDIT_RETENTION_DAYS: "0" },
    { PRIVACY_AUDIT_RETENTION_DAYS: "3651" },
    { PRIVACY_AUDIT_RETENTION_DAYS: "1.5" },
    { PRIVACY_AUDIT_RETENTION_HOLD: "yes" },
  ]) {
    assert.throws(() => resolvePrivacyAuditPolicy({
      PRIVACY_AUDIT_ENABLED: "true", PRIVACY_AUDIT_HMAC_KEY: key, ...override,
    }));
  }
});

test("access audit records only the security purpose and pseudonymised target, never request content", () => {
  const db = database();
  try {
    const req = {
      method: "GET",
      url: "/cases/PRIVATE-PATH-CANARY?case=PRIVATE-CASE-CANARY&token=PRIVATE-TOKEN-CANARY",
      headers: { cookie: "PRIVATE-COOKIE-CANARY" },
      body: "PRIVATE-BODY-CANARY",
    };
    const first = beginPrivacyAccess(db, policy(), req, session, new Date("2026-12-06T12:00:00Z"));
    finishPrivacyAccess(db, first, 403);
    assert.throws(() => finishPrivacyAccess(db, first, 200), /already completed/);
    const second = beginPrivacyAccess(db, policy(), { ...req, url: req.url.replace("PRIVATE-TOKEN-CANARY", "other") }, undefined);
    const third = beginPrivacyAccess(db, policy(), { ...req, url: req.url.replace("PRIVATE-CASE-CANARY", "other") }, session);
    const rows = db.prepare("SELECT * FROM privacy_access_events ORDER BY id").all();
    assert.equal(rows[0].purpose, "security-access-audit");
    assert.equal(rows[0].actor_oid, session.oid);
    assert.equal(rows[0].actor_role, session.role);
    assert.equal(rows[0].action, "GET /cases");
    assert.equal(rows[0].status_code, 403);
    assert.equal(rows[1].actor_oid, null);
    assert.equal(rows[1].status_code, null);
    assert.equal(rows[0].target_digest, rows[1].target_digest);
    assert.notEqual(rows[1].target_digest, rows[2].target_digest);
    assert.match(rows[0].target_digest, /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE-|fictional-officer|session-secret/);
    assert.ok(!JSON.stringify(rows).includes(key));
    assert.throws(() => db.prepare(`INSERT INTO privacy_access_events
      (occurred_at, purpose, action, target_digest) VALUES (?, ?, ?, ?)`)
      .run("2026-12-06T12:00:00.000Z", "model-training", "GET /cases", "x"), /CHECK constraint/);
    assert.notEqual(second, third);
  } finally {
    db.close();
  }
});

test("retention removes expired audit events and sessions, but a hold preserves both", () => {
  const db = database();
  try {
    const current = new Date("2026-12-06T12:00:00Z");
    const configured = { ...policy(), retentionDays: 10 };
    beginPrivacyAccess(db, configured, { method: "GET", url: "/cases/old" }, session, new Date("2026-11-25T12:00:00Z"));
    beginPrivacyAccess(db, configured, { method: "GET", url: "/cases/current" }, session, new Date("2026-11-26T12:00:00Z"));
    db.prepare("INSERT INTO auth_sessions VALUES (?)").run("2026-12-06T11:59:59.000Z");
    db.prepare("INSERT INTO auth_sessions VALUES (?)").run("2026-12-06T12:00:01.000Z");

    applyPrivacyRetention(db, { ...configured, hold: true }, current);
    assert.equal(db.prepare("SELECT count(*) AS n FROM privacy_access_events").get().n, 2);
    assert.equal(db.prepare("SELECT count(*) AS n FROM auth_sessions").get().n, 2);
    applyPrivacyRetention(db, configured, current);
    assert.equal(db.prepare("SELECT count(*) AS n FROM privacy_access_events").get().n, 1);
    assert.equal(db.prepare("SELECT count(*) AS n FROM auth_sessions").get().n, 1);
    assert.equal(db.prepare("SELECT occurred_at FROM privacy_access_events").get().occurred_at, "2026-11-26T12:00:00.000Z");
  } finally {
    db.close();
  }
});

test("retention rolls back audit deletion when session cleanup fails", () => {
  const db = database();
  try {
    beginPrivacyAccess(db, policy(), { method: "GET", url: "/cases/old" }, session, new Date("2025-01-01T00:00:00Z"));
    db.exec("DROP TABLE auth_sessions");
    assert.throws(() => applyPrivacyRetention(db, policy(), new Date("2026-12-06T12:00:00Z")), /auth_sessions/);
    assert.equal(db.prepare("SELECT count(*) AS n FROM privacy_access_events").get().n, 1);
  } finally {
    db.close();
  }
});
