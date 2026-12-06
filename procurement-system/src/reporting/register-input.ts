// Input paths for recorded source registers: a programme-level writer creates a register, and record writers append
// source records (measurement facts, bids, guardrail checks, audit records, incidents, finance records) to it. The
// server stamps recordedAt, so a record cannot be backdated into an earlier report cutoff. Case-keyed records need a
// writer grant for that case, name an existing case and become a dataset member; a case moved to its own partition is
// refused here because shared must not receive its content.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { casePartitionOf } from "../storage/case-partition-map.ts";
import {
  appendSourceRecords, invalidRecordAttribute, recordSourceRegister, registerRecordKinds, sourceRegisterKind, type RegisterKind,
  type SourceRecord,
} from "./source-registers.ts";

/** Whether the caller may write register content for a case, or programme-level content when reference is "*". */
export type RegisterWriter = (reference: string) => boolean;

const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;
const MAX_BODY = 1_000_000;
const MAX_RECORDS = 500;

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
};

async function readJson(req: IncomingMessage): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("too-large");
    chunks.push(chunk as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max = 500) => typeof value === "string" && value.length > 0 && value.length <= max;

function parseRecord(value: unknown, kinds: readonly string[], recordedAt: string, actorRole: string): SourceRecord | null {
  if (!isObject(value)) return null;
  const { id, kind, caseId, source, version, occurredAt, evidenceRef, attributes } = value;
  if (typeof id !== "string" || !ID.test(id) || typeof kind !== "string" || !kinds.includes(kind)) return null;
  if (caseId !== null && caseId !== undefined && (typeof caseId !== "string" || !ID.test(caseId))) return null;
  if (!text(source) || !text(version, 64) || typeof occurredAt !== "string" || !TIMESTAMP.test(occurredAt)) return null;
  if (Number.isNaN(Date.parse(occurredAt)) || Date.parse(occurredAt) > Date.parse(recordedAt)) return null;
  if (evidenceRef !== undefined && evidenceRef !== null && !text(evidenceRef)) return null;
  if (attributes !== undefined && !isObject(attributes)) return null;
  return { id, kind, caseId: (caseId as string | undefined) ?? null, source: source as string, version: version as string,
    occurredAt, recordedAt, actorRole, evidenceRef: (evidenceRef as string | undefined) ?? null,
    attributes: (attributes as Record<string, unknown> | undefined) ?? {} };
}

export async function handleRegisterInput(
  db: DatabaseSync, req: IncomingMessage, res: ServerResponse, url: URL, user: string, mayWrite: RegisterWriter,
): Promise<boolean> {
  const create = url.pathname === "/reporting/registers";
  const append = /^\/reporting\/registers\/([A-Za-z0-9._-]+)\/records$/.exec(url.pathname);
  if (!create && !append) return false;
  if (!user) { json(res, 401, { status: "identity-required" }); return true; }
  if (req.method !== "POST") { json(res, 405, { status: "method-not-allowed" }); return true; }
  let body: unknown;
  try { body = await readJson(req); } catch { json(res, 400, { status: "invalid-json" }); return true; }
  if (!isObject(body)) { json(res, 400, { status: "invalid-register-input" }); return true; }
  const recordedAt = new Date().toISOString();

  if (create) {
    if (!mayWrite("*")) { json(res, 403, { status: "denied" }); return true; }
    const { datasetId, kind, scope, description, settings, sourceKind } = body;
    if (typeof datasetId !== "string" || !ID.test(datasetId) || (kind !== "outcomes" && kind !== "business-case") ||
      !text(scope) || !text(description) || (settings !== undefined && !isObject(settings)) ||
      (sourceKind !== undefined && sourceKind !== "synthetic" && sourceKind !== "operational")) {
      json(res, 400, { status: "invalid-register-input" }); return true;
    }
    if (db.prepare("SELECT 1 FROM reporting_datasets WHERE id = ?").get(datasetId)) {
      json(res, 409, { status: "dataset-exists", dataset: datasetId }); return true;
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("INSERT INTO reporting_datasets VALUES (?, ?, ?, ?)").run(datasetId, (sourceKind as string | undefined) ?? "operational",
        description as string, recordedAt);
      recordSourceRegister(db, { datasetId, kind: kind as RegisterKind, scope: scope as string, description: description as string,
        settings: (settings as Record<string, unknown> | undefined) ?? {}, records: [] }, recordedAt);
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    json(res, 201, { status: "created", dataset: datasetId, kind, recordedAt });
    return true;
  }

  const datasetId = append![1];
  const kind = sourceRegisterKind(db, datasetId);
  if (!kind) { json(res, 404, { status: "unknown-register" }); return true; }
  if (!Array.isArray(body.records) || !body.records.length || body.records.length > MAX_RECORDS) {
    json(res, 400, { status: "invalid-register-input" }); return true;
  }
  const records: SourceRecord[] = [];
  for (const value of body.records) {
    const record = parseRecord(value, registerRecordKinds(kind), recordedAt, user);
    if (!record) { json(res, 400, { status: "invalid-register-record" }); return true; }
    // Absent or malformed evidence is refused rather than stored and later read as zero, known or inapplicable.
    const invalid = invalidRecordAttribute(kind, record);
    if (invalid) { json(res, 400, { status: "invalid-register-record", id: record.id, attribute: invalid }); return true; }
    records.push(record);
  }
  if (new Set(records.map((r) => r.id)).size !== records.length) { json(res, 400, { status: "duplicate-record-id" }); return true; }
  // Authorize every record before writing any, so a partly permitted batch writes nothing.
  const cases = [...new Set(records.flatMap((r) => r.caseId ? [r.caseId] : []))];
  if ((records.some((r) => !r.caseId) && !mayWrite("*")) || !cases.every((reference) => mayWrite(reference))) {
    json(res, 403, { status: "denied" }); return true;
  }
  for (const reference of cases) {
    if (casePartitionOf(db, reference)) { json(res, 409, { status: "case-partition-not-routed", case_reference: reference }); return true; }
    if (!db.prepare("SELECT 1 FROM cases WHERE reference = ?").get(reference)) {
      json(res, 404, { status: "unknown-case", case_reference: reference }); return true;
    }
  }
  db.exec("BEGIN IMMEDIATE");
  let result;
  try {
    result = appendSourceRecords(db, datasetId, records);
    if (result.status === "appended") {
      const member = db.prepare("INSERT OR IGNORE INTO reporting_dataset_cases VALUES (?, ?)");
      for (const reference of cases) member.run(datasetId, reference);
    }
    db.exec(result.status === "conflict" ? "ROLLBACK" : "COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  if (result.status === "conflict") { json(res, 409, { status: "record-id-conflict", id: result.id }); return true; }
  json(res, result.status === "appended" ? 201 : 200, { status: result.status === "appended" ? "recorded" : "duplicate",
    dataset: datasetId, ids: result.ids, recordedAt });
  return true;
}
