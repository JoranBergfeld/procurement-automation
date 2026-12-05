import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CheckpointCommit, SecondaryConfirmation, WorkspaceStore } from "./workspace.ts";

export const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
export interface CheckpointRepository {
  load(): Promise<{ version: number; bytes: Buffer }>;
  // May report the primary's own commit timestamp; the adapter's clock is used otherwise.
  compareExchange(expectedVersion: number, bytes: Buffer): Promise<{ committedAt: string } | void>;
  // Present only when the datastore has a geo-secondary. It never throws: an unreachable or lagging
  // secondary is an unconfirmed result, and link health alone is never a confirmation.
  confirmOnSecondary?(commit: CheckpointCommit, timeoutMs: number): Promise<SecondaryConfirmation>;
  close(): Promise<void>;
}

export async function openCheckpointWorkspace(
  repository: CheckpointRepository,
  initialize: (db: DatabaseSync) => void = () => {},
): Promise<WorkspaceStore> {
  const directory = await mkdtemp(join(tmpdir(), "procurement-workspace-"));
  const path = join(directory, "workspace.sqlite");
  let pending: Promise<unknown> = Promise.resolve();
  let closed = false;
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
      } finally {
        db.close();
      }
      const bytes = await readFile(path);
      if (bytes.length > MAX_CHECKPOINT_BYTES) throw new Error("Checkpoint size limit exceeded");
      // Even a read can append audit records. Never release its result before CAS commits.
      const committed = await repository.compareExchange(checkpoint.version, bytes);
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
  return {
    run: (operation) => commit(operation).then((result) => result.output),
    commit,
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
