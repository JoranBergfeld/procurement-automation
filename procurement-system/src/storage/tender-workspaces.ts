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
// image_sha256 of a registry row whose tender is held in its own case-ledger partition rather than as an image.
export const CASE_PARTITION_MARKER = "case-ledger-partition";
const WORKSPACE_ID = /^TENDER-[A-Z0-9]+(?:-[A-Z0-9]+){0,8}-SYNTHETIC$/;

export type TenderCreation = "created" | "invalid" | "exists" | "limit-reached";
/** Where tender workspaces live; every method except `store` runs inside an operation on the shared workspace. */
export interface TenderWorkspaceProvider {
  create(root: DatabaseSync, id: string, actor: string): Promise<TenderCreation>;
  list(root: DatabaseSync): Record<string, unknown>[];
  export(root: DatabaseSync, id: string): Promise<Buffer | undefined>;
  release(root: DatabaseSync, id: string): boolean;
  store(shared: WorkspaceStore, id: string): WorkspaceStore;
}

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
  const row = root.prepare("SELECT image, image_sha256 FROM tender_workspaces WHERE workspace_id = ?").get(id) as
    { image: Uint8Array; image_sha256: string } | undefined;
  // A migrated tender lives in its own case-ledger partition; image mode must not mistake its marker for an image.
  return row && row.image_sha256 !== CASE_PARTITION_MARKER ? gunzipSync(row.image) : undefined;
}

export async function createTenderWorkspace(
  root: DatabaseSync, id: string, actor: string, initialize: (db: DatabaseSync) => void,
): Promise<TenderCreation> {
  const status = reserveTenderWorkspace(root, id);
  if (status !== "created") return status;
  const { image } = await withImage(undefined, initialize, () => undefined);
  save(root, id, image, actor);
  return "created";
}

/** The registry checks shared by every provider; "created" means the id may be registered. */
export function reserveTenderWorkspace(root: DatabaseSync, id: string): TenderCreation {
  if (!validTenderWorkspaceId(id)) return "invalid";
  if (root.prepare("SELECT 1 FROM tender_workspaces WHERE workspace_id = ?").get(id)) return "exists";
  const count = root.prepare("SELECT COUNT(*) AS count FROM tender_workspaces").get() as { count: number };
  if (count.count >= MAX_TENDER_WORKSPACES) return "limit-reached";
  return "created";
}

export function registerTenderPartition(root: DatabaseSync, id: string, actor: string): void {
  const now = new Date().toISOString();
  root.prepare("INSERT INTO tender_workspaces VALUES (?, ?, ?, 0, ?, ?, ?)")
    .run(id, new Uint8Array(0), CASE_PARTITION_MARKER, actor, now, now);
}

export function isTenderPartition(root: DatabaseSync, id: string): boolean {
  return validTenderWorkspaceId(id) && Boolean(root.prepare(
    "SELECT 1 FROM tender_workspaces WHERE workspace_id = ? AND image_sha256 = ?").get(id, CASE_PARTITION_MARKER));
}

export function listTenderWorkspaces(root: DatabaseSync): Record<string, unknown>[] {
  return root.prepare(`SELECT workspace_id, image_sha256, image_bytes, created_by, created_at, updated_at,
      CASE WHEN image_sha256 = ? THEN ? ELSE 'shared-workspace-image' END AS storage
    FROM tender_workspaces ORDER BY workspace_id`).all(CASE_PARTITION_MARKER, CASE_PARTITION_MARKER) as Record<string, unknown>[];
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

/** The original layout: each tender is a compressed image inside the shared workspace. */
export function imageTenderWorkspaces(initialize: (db: DatabaseSync) => void): TenderWorkspaceProvider {
  return {
    create: (root, id, actor) => createTenderWorkspace(root, id, actor, initialize),
    list: listTenderWorkspaces,
    export: async (root, id) => exportTenderWorkspace(root, id),
    release: releaseTenderWorkspace,
    store: (shared, id) => tenderWorkspaceStore(shared, id, initialize),
  };
}
