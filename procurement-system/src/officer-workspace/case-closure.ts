import type { DatabaseSync } from "node:sqlite";

type Row = Record<string, any>;

// The workspace records that an authorised officer has administratively closed a case after its award decision. The
// legally effective award (award notice, contract signature) is made outside this workspace; this record never claims
// it, and it never depends on the simulated award signature.
export function initCaseClosure(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS case_closures (
    case_reference TEXT PRIMARY KEY, outcome TEXT NOT NULL, award_id TEXT NOT NULL, reason TEXT NOT NULL,
    closed_by TEXT NOT NULL, closed_at TEXT NOT NULL
  )`);
}

export function caseClosure(db: DatabaseSync, caseReference: string): Row | null {
  const row = db.prepare("SELECT * FROM case_closures WHERE case_reference = ?").get(caseReference) as Row | undefined;
  return row ? closureRecord(row) : null;
}

function closureRecord(row: Row): Row {
  return { case_id: row.case_reference, outcome: row.outcome, award_id: row.award_id, reason: row.reason,
    closed_by: row.closed_by, closed_at: row.closed_at, closure_kind: "administrative-workspace-closure",
    legal_effect: "none", label: "Administrative workspace closure — not a legal award or contract signature" };
}

/**
 * Closes a case on its latest award decision. The caller has already established that `user` may manage the award;
 * `usable` says whether that decision's comparison is still current and unblocked.
 */
export function closeCase(db: DatabaseSync, caseReference: string, user: string, values: URLSearchParams,
  latest: Row | undefined, usable: boolean, now: string): { status: number; body: Row } {
  if (caseClosure(db, caseReference)) return { status: 409, body: { status: "case-already-closed" } };
  const reason = values.get("reason")?.trim() ?? "";
  if (!latest || latest.award_id !== values.get("award_id") || !usable || !reason) {
    return { status: 409, body: { status: "closure-not-permitted" } };
  }
  db.prepare(`INSERT INTO case_closures (case_reference, outcome, award_id, reason, closed_by, closed_at)
    VALUES (?, 'awarded', ?, ?, ?, ?)`).run(caseReference, latest.award_id, reason, user, now);
  return { status: 201, body: caseClosure(db, caseReference)! };
}
