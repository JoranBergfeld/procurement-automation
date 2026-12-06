import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PRESERVE_ATTEMPTS, type CheckpointCommit, type DiscardPreservation, type DiscardReason, type SecondaryConfirmation,
  type WorkspaceStore } from "./workspace.ts";

export const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
export interface CheckpointRepository {
  load(): Promise<{ version: number; bytes: Buffer }>;
  // May report the primary's own commit timestamp; the adapter's clock is used otherwise.
  compareExchange(expectedVersion: number, bytes: Buffer): Promise<{ committedAt: string } | void>;
  // The current version without the payload. Optional: load() is used when absent.
  version?(): Promise<number>;
  // Present only when the datastore has a geo-secondary. It never throws: an unreachable or lagging
  // secondary is an unconfirmed result, and link health alone is never a confirmation.
  confirmOnSecondary?(commit: CheckpointCommit, timeoutMs: number): Promise<SecondaryConfirmation>;
  close(): Promise<void>;
}

export async function openCheckpointWorkspace(
  repository: CheckpointRepository,
  initialize: (db: DatabaseSync) => void = () => {},
  options: { preserveOnDiscard?: DiscardPreservation } = {},
): Promise<WorkspaceStore> {
  const directory = await mkdtemp(join(tmpdir(), "procurement-workspace-"));
  const path = join(directory, "workspace.sqlite");
  const recoveryPath = join(directory, "recovery.sqlite");
  const readPath = join(directory, "read.sqlite");
  let pending: Promise<unknown> = Promise.resolve();
  let closed = false;
  async function preserve(reason: DiscardReason): Promise<void> {
    const preservation = options.preserveOnDiscard;
    if (!preservation) return;
    try {
      const discarded = new DatabaseSync(path, { readOnly: true });
      try {
        for (let attempt = 1; ; attempt++) {
          const latest = await repository.load();
          await writeFile(recoveryPath, latest.bytes);
          const target = new DatabaseSync(recoveryPath);
          let copied: number;
          try {
            target.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;");
            initialize(target);
            copied = preservation.preserve(discarded, target, reason);
          } finally { target.close(); }
          if (!copied) return;
          const bytes = await readFile(recoveryPath);
          if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
          try {
            await repository.compareExchange(latest.version, bytes);
            return;
          } catch (error) {
            if (attempt >= PRESERVE_ATTEMPTS || !/Checkpoint conflict/.test(String((error as Error)?.message))) throw error;
          }
        }
      } finally { discarded.close(); }
    } catch (error) {
      console.error(error);
      preservation.lost(error);
    }
  }
  function commit<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
    if (closed) return Promise.reject(new Error("Workspace is closed"));
    const result = pending.then(async () => {
      const checkpoint = await repository.load();
      if (checkpoint.bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
      await writeFile(path, checkpoint.bytes);
      const db = new DatabaseSync(path);
      let output: T;
      try {
        db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;");
        // Checkpoints seeded by earlier releases lack newer tables; initialization is idempotent.
        initialize(db);
        output = await operation(db);
      } catch (error) {
        db.close();
        await preserve("operation-failed");
        throw error;
      }
      db.close();
      let committed: { committedAt: string } | void;
      let bytes: Buffer;
      try {
        bytes = await readFile(path);
        if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
        // Even a read can append audit records. Never release its result before CAS commits.
        committed = await repository.compareExchange(checkpoint.version, bytes);
      } catch (error) {
        await preserve("commit-failed");
        throw error;
      }
      return {
        output,
        commit: {
          version: checkpoint.version + 1,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          committedAt: committed?.committedAt ?? new Date().toISOString(),
        },
      };
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }
  // Initialization is skipped: it upserts the profile, so even an unchanged workspace would no longer be read-only.
  // The version is checked again after the operation, so a commit made meanwhile (a revocation, say) refuses the
  // answer just as a commit's compare-and-swap would, without writing.
  function read<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
    if (closed) return Promise.reject(new Error("Workspace is closed"));
    const result = pending.then(async () => {
      const checkpoint = await repository.load();
      if (checkpoint.bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
      await writeFile(readPath, checkpoint.bytes);
      const db = new DatabaseSync(readPath, { readOnly: true });
      let output: T;
      try {
        db.exec("PRAGMA foreign_keys = ON");
        output = await operation(db);
      } finally { db.close(); }
      const current = repository.version ? await repository.version() : (await repository.load()).version;
      if (current !== checkpoint.version) throw new Error("Checkpoint conflict");
      return output;
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }
  return {
    run: (operation) => commit(operation).then((result) => result.output),
    commit,
    read,
    ...(repository.confirmOnSecondary
      ? { confirmOnSecondary: (target: CheckpointCommit, timeoutMs: number) => repository.confirmOnSecondary!(target, timeoutMs) }
      : {}),
    async close() {
      closed = true;
      await pending;
      await repository.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
