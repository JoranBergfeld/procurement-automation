import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { openCaseLedgerWorkspace, type CaseRetention } from "./case-ledger.ts";
import { restoreDatabase, snapshotChange, type LedgerRepository } from "./ledger-store.ts";
import {
  CASE_PARTITION_MARKER, UnknownTenderWorkspace, isTenderPartition, listTenderWorkspaces, registerTenderPartition,
  reserveTenderWorkspace,
  type TenderWorkspaceProvider,
} from "./tender-workspaces.ts";
import type { WorkspaceStore } from "./workspace.ts";
import { initializeWorkspace } from "./initialize.ts";
import { casePartitionId, casePartitionOf, casePartitionsRequired, requireCasePartitions } from "./case-partition-map.ts";
import { copyCaseSplit, markCasePartition, planCaseSplit, removeCaseSplit } from "./case-split.ts";

// The partition holding everything that is not a registered tender: officer cases outside campaign runs and the
// tender registry itself. It never carries a synthetic retention schedule.
export const SHARED_CASE_PARTITION = "shared-synthetic";

/** Case-scoped ledger repositories by partition id; each call must return a fresh repository. */
export interface CasePartitions {
  repository(partitionId: string): LedgerRepository;
  /**
   * Requests deletion of every data key that encrypted any version of these ledger rows in the partition; the retention
   * identity performs it. Returns the number of keys still held for them.
   */
  shred?(partitionId: string, rowIds: string[]): Promise<number>;
}

async function withTempDatabase<T>(image: Buffer | undefined, work: (db: DatabaseSync, path: string) => T | Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), "procurement-case-partition-"));
  try {
    const path = join(directory, "workspace.sqlite");
    if (image) await writeFile(path, image);
    const db = new DatabaseSync(path);
    try { return await work(db, path); } finally { db.close(); }
  } finally { await rm(directory, { recursive: true, force: true }); }
}

async function buildImage(populate: (db: DatabaseSync) => void): Promise<Buffer> {
  const directory = await mkdtemp(join(tmpdir(), "procurement-case-image-"));
  try {
    const path = join(directory, "workspace.sqlite");
    const db = new DatabaseSync(path);
    try { populate(db); } finally { db.close(); }
    return await readFile(path);
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/**
 * Writes the genesis change of an empty partition. A partition that already has a head is never overwritten, so a
 * released tender id cannot be reused until retention has shredded it and an operator has retired the partition.
 */
export async function seedCasePartition(
  repository: LedgerRepository, populate: (db: DatabaseSync) => void, source: string, image?: Buffer,
): Promise<"seeded" | "exists"> {
  try {
    if ((await repository.read(0)).head) return "exists";
    await withTempDatabase(image, (db) => {
      db.exec("PRAGMA foreign_keys = ON");
      populate(db);
      return repository.append(snapshotChange(db, source));
    });
    return "seeded";
  } finally { await repository.close(); }
}

async function withPartition<T>(
  partitions: CasePartitions, id: string, initialize: (db: DatabaseSync) => void, work: (store: WorkspaceStore) => Promise<T>,
) {
  const store = await openCaseLedgerWorkspace(partitions.repository(id), initialize);
  try { return await work(store); } finally { await store.close(); }
}

/**
 * Tender workspaces held in their own encrypted case-ledger partitions. The shared workspace keeps only a registry
 * marker, and a request reaches a partition only while its marker exists, so the routing key is a registered id and
 * never a client-chosen partition. Release removes the marker; the partition's keys remain until retention deletes
 * them. A request that passed the marker check just before a concurrent release can still finish against the
 * partition (the check and the partition commit are not one transaction).
 */
export function casePartitionedTenders(
  partitions: CasePartitions, initialize: (db: DatabaseSync) => void,
): TenderWorkspaceProvider {
  return {
    async create(root, id, actor) {
      const status = reserveTenderWorkspace(root, id);
      if (status !== "created") return status;
      if (await seedCasePartition(partitions.repository(id), initialize, `tender-workspace:${id}`) === "exists") return "exists";
      registerTenderPartition(root, id, actor);
      return "created";
    },
    list: listTenderWorkspaces,
    async export(root, id) {
      if (!isTenderPartition(root, id)) return undefined;
      const repository = partitions.repository(id);
      const directory = await mkdtemp(join(tmpdir(), "procurement-case-export-"));
      try {
        const path = join(directory, "tender.sqlite");
        restoreDatabase(path, await repository.read(0)).close();
        return await readFile(path);
      } finally {
        await rm(directory, { recursive: true, force: true });
        await repository.close();
      }
    },
    release(root, id) {
      return isTenderPartition(root, id)
        && Number(root.prepare("DELETE FROM tender_workspaces WHERE workspace_id = ?").run(id).changes) === 1;
    },
    store(shared, id) {
      const routed = async <T>(work: (store: WorkspaceStore) => Promise<T>) => {
        if (!await shared.run((root) => isTenderPartition(root, id))) throw new UnknownTenderWorkspace();
        return withPartition(partitions, id, initialize, work);
      };
      return {
        run: (operation) => routed((store) => store.run(operation)),
        commit: (operation) => routed((store) => store.commit!(operation)),
        async close() {},
      } satisfies WorkspaceStore;
    },
  };
}

export const LEGACY_PLAINTEXT = "retained-in-append-only-legacy-tables-synthetic-only";

async function partitionHasHead(partitions: CasePartitions, id: string): Promise<boolean> {
  const repository = partitions.repository(id);
  try { return Boolean((await repository.read(0)).head); } finally { await repository.close(); }
}

/** Reads a partition's current workspace into a temporary database. */
export async function inspectPartition<T>(partitions: CasePartitions, id: string, work: (db: DatabaseSync) => T): Promise<T> {
  const repository = partitions.repository(id);
  const directory = await mkdtemp(join(tmpdir(), "procurement-case-inspect-"));
  try {
    const db = restoreDatabase(join(directory, "workspace.sqlite"), await repository.read(0));
    try { return work(db); } finally { db.close(); }
  } finally {
    await rm(directory, { recursive: true, force: true });
    await repository.close();
  }
}

/** A digest of every table's rows, independent of row order, used to recognise an exact split already written. */
function contentDigest(db: DatabaseSync): string {
  const hash = createHash("sha256");
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[];
  for (const { name } of tables) {
    const rows = db.prepare(`SELECT * FROM "${name.replaceAll('"', '""')}"`).all().map((row) => JSON.stringify(Object.entries(row),
      (_key, value) => value instanceof Uint8Array ? `x'${Buffer.from(value).toString("hex")}'` : value)).sort();
    hash.update(JSON.stringify([name, rows]));
  }
  return hash.digest("hex");
}

export type MigratedCase = {
  case_reference: string; partition_id: string; status: "seeded" | "exists";
  moved: Record<string, number>; authorization_tables: string[]; unassigned_tables: string[];
};

/**
 * Moves a whole-workspace image (checkpoint or legacy ledger) into case partitions: each image tender is seeded into
 * its own partition, each explicitly listed case into its own `case_<reference>` partition, and then the shared
 * partition is seeded with those tenders replaced by registry markers and those cases by content-free stubs plus an
 * authoritative map entry. Re-running it changes nothing. Cases can only be split before the shared partition exists,
 * because its history would otherwise keep their plaintext. The source image and the legacy ledger tables it came
 * from are append-only and still hold the plaintext, which cannot be shredded; this is acceptable only because every
 * workspace is synthetic.
 */
export async function migrateWorkspaceToCaseLedger(
  image: Buffer, partitions: CasePartitions, source: string, options: { cases?: string[]; requirePartitions?: boolean } = {},
) {
  const requested = [...new Set(options.cases ?? [])];
  for (const reference of requested) casePartitionId(reference);
  const hasRegistry = (db: DatabaseSync) =>
    Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tender_workspaces'").get());
  const legacy = await withTempDatabase(image, (db) => hasRegistry(db)
    ? db.prepare(`SELECT workspace_id, image, image_sha256 FROM tender_workspaces WHERE image_sha256 <> ?
        ORDER BY workspace_id`).all(CASE_PARTITION_MARKER) as { workspace_id: string; image: Uint8Array; image_sha256: string }[]
    : []);
  const tenders: { workspace_id: string; status: "seeded" | "exists" }[] = [];
  // While shared has no head this run publishes the routing, so every partition it routes to must hold exactly what
  // this image would write (an interrupted or concurrent identical run). Once shared exists its routing is
  // authoritative and partitions may have moved on, so nothing is re-verified or changed.
  const sharedSeeded = await partitionHasHead(partitions, SHARED_CASE_PARTITION);
  for (const tender of legacy) {
    const tenderImage = gunzipSync(tender.image);
    if (createHash("sha256").update(tenderImage).digest("hex") !== tender.image_sha256) {
      throw new Error(`Tender workspace ${tender.workspace_id} image digest mismatch; migration stopped`);
    }
    const status = await seedCasePartition(
      partitions.repository(tender.workspace_id), () => {}, `${source}:${tender.workspace_id}`, tenderImage,
    );
    if (status === "exists" && !sharedSeeded && await inspectPartition(partitions, tender.workspace_id, contentDigest)
      !== await withTempDatabase(tenderImage, contentDigest)) {
      throw new Error(`tender-partition-content-mismatch: ${tender.workspace_id} already holds content other than this image; migration stopped`);
    }
    tenders.push({ workspace_id: tender.workspace_id, status });
  }

  if (requested.length && sharedSeeded) {
    const mapped = await inspectPartition(partitions, SHARED_CASE_PARTITION,
      (db) => requested.map((reference) => casePartitionOf(db, reference)));
    if (mapped.some((entry) => !entry)) {
      throw new Error("The shared case-ledger partition is already seeded; splitting more cases now would leave their plaintext in its history");
    }
    const cases: MigratedCase[] = mapped.map((entry) => ({
      case_reference: entry!.case_reference, partition_id: entry!.partition_id, status: "exists", moved: {},
      authorization_tables: entry!.authorization_tables, unassigned_tables: entry!.unassigned_tables,
    }));
    return { shared: "exists" as const, tenders, cases, legacy_plaintext: LEGACY_PLAINTEXT };
  }

  // Case partitions are built from the source before the shared partition is seeded, like tenders, so a run that
  // stops part-way never leaves a map entry without its partition.
  const cases: MigratedCase[] = [];
  const splits = await withTempDatabase(image, async (db, path) => {
    initializeWorkspace(db);
    const planned = requested.map((reference) => planCaseSplit(db, reference));
    const images: Buffer[] = [];
    for (const split of planned) {
      images.push(await buildImage((partition) => {
        initializeWorkspace(partition, { fixtures: false });
        markCasePartition(partition);
        partition.prepare("ATTACH DATABASE ? AS source").run(path);
        copyCaseSplit(partition, split);
        partition.exec("DETACH DATABASE source");
      }));
    }
    return planned.map((split, index) => ({ split, image: images[index] }));
  });
  for (const { split, image: caseImage } of splits) {
    const partition_id = casePartitionId(split.case_reference);
    const status = await seedCasePartition(partitions.repository(partition_id), () => {}, `${source}:${partition_id}`, caseImage);
    // Only the exact intended split may already exist (an interrupted or concurrent identical run); anything else
    // would leave the shared map routing to content this migration did not write.
    if (status === "exists" && await inspectPartition(partitions, partition_id, contentDigest)
      !== await withTempDatabase(caseImage, contentDigest)) {
      throw new Error(`case-partition-content-mismatch: ${partition_id} already holds content other than this split; migration stopped`);
    }
    cases.push({ case_reference: split.case_reference, partition_id, status, moved: split.moved,
      authorization_tables: [], unassigned_tables: [] });
  }

  const shared = await seedCasePartition(partitions.repository(SHARED_CASE_PARTITION), (db) => {
    if (hasRegistry(db)) {
      db.prepare("UPDATE tender_workspaces SET image = ?, image_sha256 = ?, image_bytes = 0 WHERE image_sha256 <> ?")
        .run(new Uint8Array(0), CASE_PARTITION_MARKER, CASE_PARTITION_MARKER);
    }
    if (!cases.length && !options.requirePartitions) return;
    initializeWorkspace(db);
    for (const migrated of cases) {
      Object.assign(migrated, removeCaseSplit(db, planCaseSplit(db, migrated.case_reference), source));
    }
    // Applies only when shared is first seeded; an existing shared partition is left unchanged.
    if (options.requirePartitions) requireCasePartitions(db, source);
  }, source, image);
  // Shared gained a head after the check above (a concurrent seed): succeed only if it already holds everything this
  // run would have written.
  if (shared === "exists") {
    const unmet = await inspectPartition(partitions, SHARED_CASE_PARTITION, (db) => {
      const problems: string[] = [];
      for (const migrated of cases) {
        const entry = casePartitionOf(db, migrated.case_reference);
        if (!entry || entry.status !== "active" || entry.partition_id !== migrated.partition_id) {
          problems.push(`case ${migrated.case_reference} is not mapped to ${migrated.partition_id}`);
          continue;
        }
        migrated.authorization_tables = entry.authorization_tables;
        migrated.unassigned_tables = entry.unassigned_tables;
      }
      if (options.requirePartitions && !casePartitionsRequired(db)) problems.push("case partitions are not required");
      const plaintext = hasRegistry(db) ? db.prepare(`SELECT workspace_id FROM tender_workspaces WHERE image_sha256 <> ?
        AND workspace_id IN (SELECT value FROM json_each(?))`).all(CASE_PARTITION_MARKER,
        JSON.stringify(legacy.map((tender) => tender.workspace_id))) as { workspace_id: string }[] : [];
      for (const { workspace_id } of plaintext) problems.push(`tender ${workspace_id} is not a partition marker`);
      return problems;
    });
    if (unmet.length) throw new Error(`shared-postcondition-unmet: ${unmet.join("; ")}`);
  }
  return { shared, tenders, cases, legacy_plaintext: LEGACY_PLAINTEXT };
}

/**
 * Synthetic retention for tender partitions: every row written to a tender partition expires the configured number
 * of whole days after it was written. It is not an authority retention schedule and never applies to the shared
 * partition; unset means no expiry.
 */
export function syntheticPartitionRetention(env: NodeJS.ProcessEnv, partitionId: string, now = new Date()): CaseRetention {
  const value = env.CASE_LEDGER_SYNTHETIC_RETENTION_DAYS;
  if (value === undefined || value === "" || partitionId === SHARED_CASE_PARTITION) return () => null;
  const days = Number(value);
  if (!Number.isInteger(days) || days < 1) throw new Error("CASE_LEDGER_SYNTHETIC_RETENTION_DAYS must be a positive whole number");
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
  return () => expiresAt;
}
