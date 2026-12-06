import { pathToFileURL } from "node:url";
import { resolveRuntimeMode } from "../officer-workspace/runtime-guard.ts";
import type { CaseLedgerBackend } from "./case-ledger.ts";

export function assertCaseLedgerSyntheticOnly(env: NodeJS.ProcessEnv) {
  resolveRuntimeMode(env);
  if (env.NODE_ENV === "production") throw new Error("Refusing production: case-ledger retention is synthetic-only");
}

type ExpiredKeyCount = Pick<Required<CaseLedgerBackend>, "expiredKeys">;
/**
 * `secondary` reads the geo-secondary. `expiredKeys` counts every key due at `now` that it can still read: case keys
 * and, when `journal` is configured, journal keys too. `erasedJournalKeys` counts its erased journal keys; erasure is
 * final, so reaching the primary's count confirms that shredded and reconciled journal keys, which carry no expiry,
 * have replicated as well.
 */
export type SecondaryKeyCounts = ExpiredKeyCount & { erasedJournalKeys?(): Promise<number> };
/** The inference call journal's key retention (see call-journal.ts), kept structural so this job stays light. */
export type JournalKeyRetention = {
  retainKeys(now: string): Promise<number>; expiredKeys(now: string): Promise<number>; erasedKeys?(): Promise<number>;
};
export type RetentionOptions = { secondary?: SecondaryKeyCounts; journal?: JournalKeyRetention; timeoutMs?: number; pollMs?: number };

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

async function confirmSecondaryErasure(
  secondary: SecondaryKeyCounts, now: string, journalErased: number | null, timeoutMs: number, pollMs: number,
) {
  const started = Date.now();
  let polls = 0;
  for (;;) {
    const remaining = await secondary.expiredKeys(now);
    const seen = journalErased === null ? null : await secondary.erasedJournalKeys!();
    polls++;
    const elapsed = Date.now() - started;
    const confirmed = remaining === 0 && (seen === null || seen >= journalErased!);
    if (confirmed || elapsed >= timeoutMs) {
      return {
        confirmed, remaining, polls, elapsed_ms: elapsed, method: "secondary-expired-key-count",
        ...(seen === null ? {} : { journal_keys_erased_on_primary: journalErased, journal_keys_erased_on_secondary: seen }),
      };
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
  const { journal, secondary } = options;
  // Case keys and journal keys are erased independently in the same run, so a failure of either never leaves the
  // other's due keys in place; the run still fails, before any confirmation is reported.
  const [cases, journals] = await Promise.allSettled([
    backend.retain(now),
    journal ? journal.retainKeys(now) : Promise.resolve(null),
  ]);
  const failures = [cases, journals].flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, "Case retention did not complete");
  const deleted = (cases as PromiseFulfilledResult<number>).value;
  // Shredded and reconciled journal keys carry no expiry, so only the erased counts can confirm them on the secondary;
  // without both counts that confirmation is impossible and is reported as failed, never inferred from expiry alone.
  const journalCountsMissing = Boolean(journal && secondary && !(journal.erasedKeys && secondary.erasedJournalKeys));
  const journalErased = journal?.erasedKeys && secondary?.erasedJournalKeys ? await journal.erasedKeys() : null;
  const journalKeys = journal
    ? { erased: (journals as PromiseFulfilledResult<number>).value, primary_expired_remaining: await journal.expiredKeys(now) }
    : { covered: false, reason: "no-call-journal-configured" };
  return {
    source: "case-ledger-retention", synthetic_only: true, observed_at: now, keys_deleted: deleted,
    cache_policy: "memory-only-discard-after-operation",
    ...(backend.expiredKeys ? { primary_expired_keys_remaining: await backend.expiredKeys(now) } : {}),
    journal_keys: journalKeys,
    secondary_erasure: journalCountsMissing
      ? { confirmed: false, reason: "journal-erased-key-counts-unavailable", method: "secondary-erased-journal-key-count" }
      : secondary
      ? await confirmSecondaryErasure(secondary, now, journalErased, options.timeoutMs ?? 60_000, options.pollMs ?? 2_000)
      : { confirmed: null, reason: "no-geo-secondary-configured" },
    backup_erasure: backup,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertCaseLedgerSyntheticOnly(process.env);
  const { connectSql } = await import("./azure-sql.ts");
  const { sqlCaseLedgerBackend, sqlExpiredKeyCount } = await import("./azure-sql-case-ledger.ts");
  const { sqlRetainJournalKeys, sqlExpiredJournalKeyCount, sqlErasedJournalKeyCount } = await import("./azure-sql-call-journal.ts");
  const pool = await connectSql(process.env);
  const secondaryServer = process.env.AZURE_SQL_SECONDARY_SERVER;
  const secondary = secondaryServer ? await connectSql(process.env, secondaryServer) : undefined;
  try {
    const journal = {
      retainKeys: (now: string) => sqlRetainJournalKeys(pool, now),
      expiredKeys: (now: string) => sqlExpiredJournalKeyCount(pool, now),
      erasedKeys: () => sqlErasedJournalKeyCount(pool),
    };
    const report = await runCaseRetention(sqlCaseLedgerBackend(pool), process.env, undefined, {
      journal,
      ...(secondary ? {
        secondary: {
          expiredKeys: async (now: string) => await sqlExpiredKeyCount(secondary, now) + await sqlExpiredJournalKeyCount(secondary, now),
          erasedJournalKeys: () => sqlErasedJournalKeyCount(secondary),
        },
      } : {}),
    });
    console.log(JSON.stringify(report));
    if (report.secondary_erasure.confirmed === false || (report.primary_expired_keys_remaining ?? 0) !== 0
      || ("primary_expired_remaining" in report.journal_keys && report.journal_keys.primary_expired_remaining !== 0)) {
      process.exitCode = 1;
    }
  } finally {
    await secondary?.close();
    await pool.close();
  }
}
