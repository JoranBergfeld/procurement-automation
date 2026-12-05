import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { WorkspaceStore } from "./workspace.ts";

export const MAX_CHECKPOINT_BYTES = 16 * 1024 * 1024;
export interface CheckpointRepository {
  load(): Promise<{ version: number; bytes: Buffer }>;
  compareExchange(expectedVersion: number, bytes: Buffer): Promise<void>;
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
  return {
    run<T>(operation: (db: DatabaseSync) => T | Promise<T>) {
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
        await repository.compareExchange(checkpoint.version, bytes);
        return output;
      });
      pending = result.then(() => undefined, () => undefined);
      return result;
    },
    async close() {
      closed = true;
      await pending;
      await repository.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
