import { createHmac } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { requestLabel } from "../monitoring/telemetry.ts";
import type { Session } from "./accounts.ts";

export type PrivacyAuditPolicy = {
  key: Buffer;
  retentionDays: number;
  hold: boolean;
};

export function resolvePrivacyAuditPolicy(env: NodeJS.ProcessEnv): PrivacyAuditPolicy | undefined {
  const enabled = env.PRIVACY_AUDIT_ENABLED ?? "false";
  if (enabled === "false") return undefined;
  if (enabled !== "true") throw new Error("PRIVACY_AUDIT_ENABLED must be true or false");
  const key = env.PRIVACY_AUDIT_HMAC_KEY ?? "";
  if (!/^[a-f0-9]{64}$/i.test(key)) throw new Error("PRIVACY_AUDIT_HMAC_KEY must be a 32-byte hexadecimal key");
  const days = env.PRIVACY_AUDIT_RETENTION_DAYS ?? "180";
  if (!/^[0-9]+$/.test(days) || Number(days) < 1 || Number(days) > 3650) {
    throw new Error("PRIVACY_AUDIT_RETENTION_DAYS must be between 1 and 3650");
  }
  const hold = env.PRIVACY_AUDIT_RETENTION_HOLD ?? "false";
  if (hold !== "true" && hold !== "false") throw new Error("PRIVACY_AUDIT_RETENTION_HOLD must be true or false");
  return { key: Buffer.from(key, "hex"), retentionDays: Number(days), hold: hold === "true" };
}

export function initPrivacyAudit(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS privacy_access_events (
      id INTEGER PRIMARY KEY, occurred_at TEXT NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose = 'security-access-audit'),
      actor_oid TEXT, actor_role TEXT, action TEXT NOT NULL,
      target_digest TEXT NOT NULL, status_code INTEGER
    );
    CREATE INDEX IF NOT EXISTS privacy_access_events_time ON privacy_access_events (occurred_at);
  `);
}

export function beginPrivacyAccess(
  db: DatabaseSync, policy: PrivacyAuditPolicy, req: Pick<IncomingMessage, "url" | "method">,
  session: Session | undefined, now = new Date(),
): number | bigint {
  const url = new URL(req.url ?? "/", "http://localhost");
  const target = JSON.stringify([url.pathname, url.searchParams.get("case")]);
  const digest = createHmac("sha256", policy.key).update("privacy-access-target\0").update(target).digest("hex");
  return db.prepare(`INSERT INTO privacy_access_events
    (occurred_at, purpose, actor_oid, actor_role, action, target_digest, status_code)
    VALUES (?, 'security-access-audit', ?, ?, ?, ?, NULL)`)
    .run(now.toISOString(), session?.oid ?? null, session?.role ?? null, requestLabel(req), digest).lastInsertRowid;
}

export function finishPrivacyAccess(db: DatabaseSync, id: number | bigint, status: number): void {
  if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error("Invalid privacy audit status");
  const result = db.prepare("UPDATE privacy_access_events SET status_code = ? WHERE id = ? AND status_code IS NULL")
    .run(status, id);
  if (result.changes !== 1) throw new Error("Privacy audit attempt is missing or already completed");
}

export function applyPrivacyRetention(db: DatabaseSync, policy: PrivacyAuditPolicy, now = new Date()): void {
  if (policy.hold) return;
  const cutoff = new Date(now.getTime() - policy.retentionDays * 86_400_000).toISOString();
  db.exec("SAVEPOINT privacy_retention");
  try {
    db.prepare("DELETE FROM privacy_access_events WHERE occurred_at < ?").run(cutoff);
    db.prepare("DELETE FROM auth_sessions WHERE expires_at <= ?").run(now.toISOString());
    db.exec("RELEASE privacy_retention");
  } catch (error) {
    db.exec("ROLLBACK TO privacy_retention; RELEASE privacy_retention");
    throw error;
  }
}
