import { DatabaseSync } from "node:sqlite";

export interface WorkspaceStore {
  run<T>(operation: (db: DatabaseSync) => T | Promise<T>): Promise<T>;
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
