import { pathToFileURL } from "node:url";
import { resolveRuntimeMode } from "../officer-workspace/runtime-guard.ts";
import type { CaseLedgerBackend } from "./case-ledger.ts";

export function assertCaseLedgerSyntheticOnly(env: NodeJS.ProcessEnv) {
  resolveRuntimeMode(env);
  if (env.NODE_ENV === "production") throw new Error("Refusing production: case-ledger retention is synthetic-only");
}

type ExpiredKeyCount = Pick<Required<CaseLedgerBackend>, "expiredKeys">;
export type RetentionOptions = { secondary?: ExpiredKeyCount; timeoutMs?: number; pollMs?: number };

// Deleted keys stay recoverable from point-in-time backups for their retention window; the deployment must declare it.
function backupErasure(env: NodeJS.ProcessEnv, now: string) {
  const value = env.SQL_BACKUP_RETENTION_DAYS;
  const days = value === undefined ? null : Number(value);
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 35)) {
    throw new Error("SQL_BACKUP_RETENTION_DAYS must be the database's point-in-time retention in days (1-35)");
  }
  return {
    basis: days === null ? "unknown" : "SQL_BACKUP_RETENTION_DAYS", backup_retention_days: days,
    recoverable_until: days === null ? null : new Date(Date.parse(now) + days * 86_400_000).toISOString(),
    // Long-term retention would keep deleted keys for years; nothing here can observe that it is off.
    long_term_retention: "must-be-disabled-unverified",
  };
}

async function confirmSecondaryErasure(secondary: ExpiredKeyCount, now: string, timeoutMs: number, pollMs: number) {
  const started = Date.now();
  let polls = 0;
  for (;;) {
    const remaining = await secondary.expiredKeys(now);
    polls++;
    const elapsed = Date.now() - started;
    if (remaining === 0 || elapsed >= timeoutMs) {
      return { confirmed: remaining === 0, remaining, polls, elapsed_ms: elapsed, method: "secondary-expired-key-count" };
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(timeoutMs - elapsed, 0))));
  }
}

export async function runCaseRetention(
  backend: Pick<CaseLedgerBackend, "retain" | "expiredKeys">, env: NodeJS.ProcessEnv, now = new Date().toISOString(),
  options: RetentionOptions = {},
) {
  assertCaseLedgerSyntheticOnly(env);
  const backup = backupErasure(env, now);
  const deleted = await backend.retain(now);
  return {
    source: "case-ledger-retention", synthetic_only: true, observed_at: now, keys_deleted: deleted,
    cache_policy: "memory-only-discard-after-operation",
    ...(backend.expiredKeys ? { primary_expired_keys_remaining: await backend.expiredKeys(now) } : {}),
    secondary_erasure: options.secondary
      ? await confirmSecondaryErasure(options.secondary, now, options.timeoutMs ?? 60_000, options.pollMs ?? 2_000)
      : { confirmed: null, reason: "no-geo-secondary-configured" },
    backup_erasure: backup,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertCaseLedgerSyntheticOnly(process.env);
  const { connectSql } = await import("./azure-sql.ts");
  const { sqlCaseLedgerBackend, sqlExpiredKeyCount } = await import("./azure-sql-case-ledger.ts");
  const pool = await connectSql(process.env);
  const secondaryServer = process.env.AZURE_SQL_SECONDARY_SERVER;
  const secondary = secondaryServer ? await connectSql(process.env, secondaryServer) : undefined;
  try {
    const report = await runCaseRetention(sqlCaseLedgerBackend(pool), process.env, undefined,
      secondary ? { secondary: { expiredKeys: (now) => sqlExpiredKeyCount(secondary, now) } } : {});
    console.log(JSON.stringify(report));
    if (report.secondary_erasure.confirmed === false || (report.primary_expired_keys_remaining ?? 0) !== 0) process.exitCode = 1;
  } finally {
    await secondary?.close();
    await pool.close();
  }
}
