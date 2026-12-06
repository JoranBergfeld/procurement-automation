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
 * and, when `journal` is configured, journal keys too. `heldKeys` counts how many of the case keys the primary deleted
 * in this run that copy still holds. It is the fence that confirms shredded case keys: a secondary that has not yet
 * replicated a shred request has no marker for those keys, so its own due count reads zero while it still holds them.
 * `erasedJournalKeys` counts its erased journal keys; erasure is final, so reaching the primary's count confirms that
 * shredded and reconciled journal keys, which carry no expiry, have replicated as well. `role` reports what the reader
 * is connected to now; only `geo-secondary` can confirm, so a reader that is, or has become, the primary never does.
 */
export type SecondaryKeyCounts = ExpiredKeyCount & {
  role?(): Promise<ReplicaRole>;
  heldKeys?(keyIds: string[]): Promise<number>;
  erasedJournalKeys?(): Promise<number>;
};
export type ReplicaRole = "geo-secondary" | "primary" | "unknown";
/** The inference call journal's key retention (see call-journal.ts), kept structural so this job stays light. */
export type JournalKeyRetention = {
  retainKeys(now: string): Promise<number>; expiredKeys(now: string): Promise<number>; erasedKeys?(): Promise<number>;
};
export type RetentionOptions = { secondary?: SecondaryKeyCounts; journal?: JournalKeyRetention; timeoutMs?: number; pollMs?: number };

export type ReplicaState = { server: string; updateability: string };
/**
 * Binds the secondary reader to the failover group's actual geo-secondary, observed from both connections at the time
 * of the read: the job's primary must accept writes, the reader must be read-only on a different logical server, and,
 * when the partners are configured, both must be partners. A reader that was promoted is the primary; anything that
 * cannot be established is unknown. Neither confirms.
 */
export function secondaryRole(primary: ReplicaState, reader: ReplicaState, partners: string[]): ReplicaRole {
  const named = (state: ReplicaState) => state.server.toLowerCase();
  if (reader.updateability === "READ_WRITE") return "primary";
  if (primary.updateability !== "READ_WRITE" || reader.updateability !== "READ_ONLY") return "unknown";
  if (!named(primary) || !named(reader) || named(primary) === named(reader)) return "unknown";
  if (partners.length && !(partners.includes(named(primary)) && partners.includes(named(reader)))) return "unknown";
  return "geo-secondary";
}

// Mirrors geoPartners() in azure-sql.ts without importing mssql, so this job stays light.
const geoNames = (env: NodeJS.ProcessEnv) => (env.AZURE_SQL_GEO_PARTNERS ?? "").split(",").map((name) => name.trim().toLowerCase())
  .filter(Boolean);
const geoConfigured = (env: NodeJS.ProcessEnv) => geoNames(env).length > 0;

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

const HELD_KEY_BATCH = 1000;

async function confirmSecondaryErasure(
  secondary: Required<Pick<SecondaryKeyCounts, "role" | "heldKeys">> & SecondaryKeyCounts, now: string,
  erasedKeyIds: string[], deletedThisRun: number, journalErased: number | null, timeoutMs: number, pollMs: number,
) {
  const started = Date.now();
  let polls = 0;
  for (;;) {
    const before = await secondary.role();
    const remaining = await secondary.expiredKeys(now);
    let held = 0;
    for (let i = 0; i < erasedKeyIds.length; i += HELD_KEY_BATCH) held += await secondary.heldKeys(erasedKeyIds.slice(i, i + HELD_KEY_BATCH));
    const seen = journalErased === null ? null : await secondary.erasedJournalKeys!();
    // Read again after counting, so a failover between the reads cannot pass the primary's counts off as the secondary's.
    const after = await secondary.role();
    polls++;
    const elapsed = Date.now() - started;
    const counts = {
      remaining, keys_deleted_on_primary: erasedKeyIds.length, keys_deleted_this_run: deletedThisRun, deleted_keys_held_on_secondary: held, polls, elapsed_ms: elapsed,
      method: "secondary-key-absence",
      ...(seen === null ? {} : { journal_keys_erased_on_primary: journalErased, journal_keys_erased_on_secondary: seen }),
    };
    if (before !== "geo-secondary" || after !== "geo-secondary") {
      return { confirmed: false, reason: "secondary-role-not-geo-secondary", role: before !== "geo-secondary" ? before : after, ...counts };
    }
    const confirmed = remaining === 0 && held === 0 && (seen === null || seen >= journalErased!);
    if (confirmed || elapsed >= timeoutMs) return { confirmed, ...counts };
    await new Promise((resolve) => setTimeout(resolve, Math.min(pollMs, Math.max(timeoutMs - elapsed, 0))));
  }
}

export async function runCaseRetention(
  backend: Pick<CaseLedgerBackend, "retain" | "expiredKeys" | "retainKeyIds" | "shreddedKeyIds">, env: NodeJS.ProcessEnv, now = new Date().toISOString(),
  options: RetentionOptions = {},
) {
  assertCaseLedgerSyntheticOnly(env);
  const backup = backupErasure(env, now);
  const { journal, secondary } = options;
  // Case keys and journal keys are erased independently in the same run, so a failure of either never leaves the
  // other's due keys in place; the run still fails, before any confirmation is reported.
  // The primary's own record of which keys it deleted is what confirmation checks against, never the secondary's markers.
  const [cases, journals] = await Promise.allSettled([
    backend.retainKeyIds ? backend.retainKeyIds(now) : backend.retain(now),
    journal ? journal.retainKeys(now) : Promise.resolve(null),
  ]);
  const failures = [cases, journals].flatMap((result) => result.status === "rejected" ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, "Case retention did not complete");
  const retained = (cases as PromiseFulfilledResult<number | string[]>).value;
  const deletedKeyIds = Array.isArray(retained) ? retained : null;
  const deleted = deletedKeyIds ? deletedKeyIds.length : retained as number;
  // The fence covers every shredded key the primary no longer holds, not only this run's deletions: an earlier run whose
  // confirmation timed out would otherwise confirm on a run that deletes nothing, while the secondary, which counts
  // only expired keys as due, still holds the shredded ones.
  const erasedKeyIds = deletedKeyIds && backend.shreddedKeyIds && secondary
    ? [...new Set([...deletedKeyIds, ...await backend.shreddedKeyIds()])] : null;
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
      : !secondary
      // A configured failover group always has a secondary to confirm on; only single-region operation has none.
      ? geoConfigured(env)
        ? { confirmed: false, reason: "geo-secondary-reader-missing" }
        : { confirmed: null, reason: "no-geo-secondary-configured" }
      : !secondary.role
      ? { confirmed: false, reason: "secondary-role-unverifiable" }
      : !erasedKeyIds || !secondary.heldKeys
      ? { confirmed: false, reason: "deleted-key-fence-unavailable", keys_deleted_this_run: deleted }
      : await confirmSecondaryErasure({ ...secondary, role: secondary.role, heldKeys: secondary.heldKeys }, now, erasedKeyIds,
        deleted, journalErased, options.timeoutMs ?? 60_000, options.pollMs ?? 2_000),
    backup_erasure: backup,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assertCaseLedgerSyntheticOnly(process.env);
  const { connectSql } = await import("./azure-sql.ts");
  const { sqlCaseLedgerBackend, sqlExpiredKeyCount, sqlHeldKeyCount, sqlReplicaState } = await import("./azure-sql-case-ledger.ts");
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
          // AZURE_SQL_SECONDARY_SERVER names a fixed server, which a failover promotes, so its role is read on every poll.
          role: async () => secondaryRole(await sqlReplicaState(pool), await sqlReplicaState(secondary), geoNames(process.env)),
          heldKeys: (keyIds: string[]) => sqlHeldKeyCount(secondary, keyIds),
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
