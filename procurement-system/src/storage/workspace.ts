import { DatabaseSync } from "node:sqlite";

// One durable primary commit of the workspace.
export type CheckpointCommit = { version: number; sha256: string; committedAt: string };

// What the geo-secondary was observed to hold for one specific commit. Unconfirmed results carry a failure.
export type SecondaryConfirmation = {
  confirmed: boolean;
  method: string;
  checkpoint_version: number | null;
  checkpoint_sha256: string | null;
  primary_committed_at: string | null;
  primary_server: string | null;
  secondary_server: string | null;
  secondary_version: number | null;
  secondary_observed_at: string | null;
  confirmed_at: string | null;
  elapsed_ms: number;
  timeout_ms: number;
  failure: string | null;
  // Set only by a synthetic exercise schedule: how long the start of the real fence was held, and, when it was
  // held past the timeout, what the real fence observed afterwards. A late confirmation never changes the outcome.
  held_ms?: number;
  late_confirmation?: SecondaryConfirmation | null;
};

// Durable SQL storage modes: the whole-file checkpoint, row changes committed to Azure SQL ledger tables, and those
// row changes encrypted per record in case partitions (synthetic-only; it has no geo-secondary fence, so acknowledgements
// that need one fail closed as unconfirmed).
export const DURABLE_SQL_STORAGE = ["azure-sql-checkpoint", "azure-sql-ledger", "azure-sql-case-ledger"] as const;

/** Whether the workspace runs on durable Azure SQL storage, where acknowledgements need real evidence. */
export function durableSqlStorage(env: NodeJS.ProcessEnv = process.env): boolean {
  return (DURABLE_SQL_STORAGE as readonly (string | undefined)[]).includes(env.WORKSPACE_STORAGE);
}

// Lets an operation's audit records outlive the operation. `preserve` copies them from the discarded workspace into the
// latest committed workspace and returns how many it copied; `lost` is told when that cannot be committed. A store may
// skip preservation when the discarded operation changed none of `tables`.
export type DiscardReason = "operation-failed" | "commit-failed";
export type DiscardPreservation = {
  tables?: string[];
  preserve(discarded: DatabaseSync, target: DatabaseSync, reason: DiscardReason): number;
  lost(error: unknown): void;
};
export const PRESERVE_ATTEMPTS = 3;

export interface WorkspaceStore {
  run<T>(operation: (db: DatabaseSync) => T | Promise<T>): Promise<T>;
  // Only stores with a separately committed checkpoint report what they committed.
  commit?<T>(operation: (db: DatabaseSync) => T | Promise<T>): Promise<{ output: T; commit: CheckpointCommit }>;
  // Runs against a read-only copy of the latest checkpoint and commits nothing; any write the operation attempts throws.
  read?<T>(operation: (db: DatabaseSync) => T | Promise<T>): Promise<T>;
  // Only stores with a geo-secondary can confirm a commit on it.
  confirmOnSecondary?(commit: CheckpointCommit, timeoutMs: number): Promise<SecondaryConfirmation>;
  close(): Promise<void>;
}

export async function openLocalWorkspace(path: string, initialize: (db: DatabaseSync) => void): Promise<WorkspaceStore> {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys = ON");
  try { initialize(db); } catch (error) {
    db.close();
    throw error;
  }
  let pending: Promise<unknown> = Promise.resolve();
  return {
    run<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
      const result = pending.then(() => operation(db));
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
    async close() {
      await pending;
      db.close();
    },
  };
}
