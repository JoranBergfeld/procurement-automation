import type { DatabaseSync } from "node:sqlite";

export function initRequirementVersioning(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS requirement_version_prefixes (
    case_reference TEXT PRIMARY KEY,
    version_prefix TEXT NOT NULL UNIQUE CHECK (length(version_prefix) > 0 AND version_prefix NOT GLOB '*[^A-Za-z0-9-]*')
  )`);
}

function versionPrefix(db: DatabaseSync, reference: string): string {
  const previous = db.prepare("SELECT id, number FROM versions WHERE case_reference = ? ORDER BY number DESC LIMIT 1")
    .get(reference) as { id: string; number: number } | undefined;
  const suffix = previous && `-REQ-V${previous.number}`;
  if (previous && suffix && previous.id.endsWith(suffix)) return previous.id.slice(0, -suffix.length);
  const configured = db.prepare("SELECT version_prefix FROM requirement_version_prefixes WHERE case_reference = ?")
    .get(reference) as { version_prefix: string } | undefined;
  const prefix = configured?.version_prefix ?? reference;
  const reserved = db.prepare("SELECT 1 FROM requirement_version_prefixes WHERE version_prefix = ? AND case_reference != ?")
    .get(prefix, reference);
  const inUse = db.prepare(`SELECT 1 FROM versions
    WHERE case_reference != ? AND id = ? || '-REQ-V' || number LIMIT 1`).get(reference, prefix);
  return reserved || inUse ? `case:${reference}` : prefix;
}

export function requirementVersionId(db: DatabaseSync, reference: string, number: number): string {
  return `${versionPrefix(db, reference)}-REQ-V${number}`;
}

export function requirementDraftAuthor(db: DatabaseSync, reference: string): string {
  return `requirements-agent-${versionPrefix(db, reference).toLowerCase()}`;
}
