import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync, gzipSync } from "node:zlib";
import type { WorkspaceStore } from "./workspace.ts";

// A tender workspace is a complete, separately seeded workspace image for one synthetic campaign tender run.
// Images are kept compressed inside the shared workspace, so they share its durability (the Azure SQL checkpoint)
// and need no SQL schema or permission change. They are isolation for synthetic runs, not a security boundary.
export const TENDER_WORKSPACE_HEADER = "x-synthetic-tender-workspace";
export const MAX_TENDER_WORKSPACES = 40;
const WORKSPACE_ID = /^TENDER-[A-Z0-9]+(?:-[A-Z0-9]+){0,8}-SYNTHETIC$/;

export class UnknownTenderWorkspace extends Error {
  constructor() {
    super("Unknown tender workspace");
    this.name = "UnknownTenderWorkspace";
  }
}

export function validTenderWorkspaceId(id: string): boolean {
  return id.length <= 64 && WORKSPACE_ID.test(id);
}

export function initTenderWorkspaces(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS tender_workspaces (
    workspace_id TEXT PRIMARY KEY, image BLOB NOT NULL, image_sha256 TEXT NOT NULL, image_bytes INTEGER NOT NULL,
    created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tender_workspace_assignments (
    identity TEXT NOT NULL, permission TEXT NOT NULL, status TEXT NOT NULL,
    PRIMARY KEY (identity, permission)
  )`);
}

export function hasTenderWorkspacePermission(db: DatabaseSync, identity: string | undefined, permission: string): boolean {
  return !!identity && !!db.prepare(`SELECT 1 FROM tender_workspace_assignments
    WHERE identity = ? AND permission = ? AND status = 'active'`).get(identity, permission);
}

async function withImage<T>(
  image: Buffer | undefined, initialize: (db: DatabaseSync) => void, operation: (db: DatabaseSync) => T | Promise<T>,
): Promise<{ output: T; image: Buffer }> {
  const directory = await mkdtemp(join(tmpdir(), "procurement-tender-"));
  try {
    const path = join(directory, "tender.sqlite");
    if (image) await writeFile(path, image);
    const db = new DatabaseSync(path);
    let output: T;
    try {
      db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;");
      initialize(db);
      output = await operation(db);
    } finally {
      db.close();
    }
    return { output, image: await readFile(path) };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function save(root: DatabaseSync, id: string, image: Buffer, actor?: string): void {
  const now = new Date().toISOString();
  const digest = createHash("sha256").update(image).digest("hex");
  if (actor) {
    root.prepare("INSERT INTO tender_workspaces VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(id, gzipSync(image), digest, image.length, actor, now, now);
  } else {
    root.prepare("UPDATE tender_workspaces SET image = ?, image_sha256 = ?, image_bytes = ?, updated_at = ? WHERE workspace_id = ?")
      .run(gzipSync(image), digest, image.length, now, id);
  }
}

function load(root: DatabaseSync, id: string): Buffer | undefined {
  if (!validTenderWorkspaceId(id)) return undefined;
  const row = root.prepare("SELECT image FROM tender_workspaces WHERE workspace_id = ?").get(id) as { image: Uint8Array } | undefined;
  return row ? gunzipSync(row.image) : undefined;
}

export async function createTenderWorkspace(
  root: DatabaseSync, id: string, actor: string, initialize: (db: DatabaseSync) => void,
): Promise<"created" | "invalid" | "exists" | "limit-reached"> {
  if (!validTenderWorkspaceId(id)) return "invalid";
  if (root.prepare("SELECT 1 FROM tender_workspaces WHERE workspace_id = ?").get(id)) return "exists";
  const count = root.prepare("SELECT COUNT(*) AS count FROM tender_workspaces").get() as { count: number };
  if (count.count >= MAX_TENDER_WORKSPACES) return "limit-reached";
  const { image } = await withImage(undefined, initialize, () => undefined);
  save(root, id, image, actor);
  return "created";
}

export function listTenderWorkspaces(root: DatabaseSync): Record<string, unknown>[] {
  return root.prepare(`SELECT workspace_id, image_sha256, image_bytes, created_by, created_at, updated_at
    FROM tender_workspaces ORDER BY workspace_id`).all() as Record<string, unknown>[];
}

/** Removes a tender's image from the shared workspace once its evidence has been exported. */
export function releaseTenderWorkspace(root: DatabaseSync, id: string): boolean {
  if (!validTenderWorkspaceId(id)) return false;
  return Number(root.prepare("DELETE FROM tender_workspaces WHERE workspace_id = ?").run(id).changes) === 1;
}

export function exportTenderWorkspace(root: DatabaseSync, id: string): Buffer | undefined {
  return load(root, id);
}

// Every operation loads the tender's image from the shared workspace, runs against it and stores the result in the
// same shared-workspace operation, so a tender shares the durable commit of the request that changed it.
export function tenderWorkspaceStore(
  store: WorkspaceStore, id: string, initialize: (db: DatabaseSync) => void,
): WorkspaceStore {
  const within = <T>(operation: (db: DatabaseSync) => T | Promise<T>) => async (root: DatabaseSync) => {
    const image = load(root, id);
    if (!image) throw new UnknownTenderWorkspace();
    const result = await withImage(image, initialize, operation);
    save(root, id, result.image);
    return result.output;
  };
  return {
    run: (operation) => store.run(within(operation)),
    // A tender's commit is the shared workspace's commit, so its geo-secondary confirmation is the shared one too.
    ...(store.commit ? { commit: (operation) => store.commit!(within(operation)) } : {}),
    ...(store.confirmOnSecondary ? { confirmOnSecondary: (commit, timeoutMs) => store.confirmOnSecondary!(commit, timeoutMs) } : {}),
    async close() {},
  } satisfies WorkspaceStore;
}
