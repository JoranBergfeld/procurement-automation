import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

type Row = Record<string, any>;
export type EvidenceInconsistency = {
  decision: "offer-acceptance" | "offer-review" | "officer-assessment"; decision_id: string; tender: string;
  supplier_organisation: string; offer_version: string; evidence_id: string; problem: "evidence-missing" | "evidence-hash-mismatch";
};

/**
 * Checks that every recorded decision still has the supporting evidence it refers to, with the recorded content
 * hash. It is meant for the state found after a regional failover: it reads references and hashes only, never
 * scans a ledger, and does not repair anything. A missing item means the decision cannot be relied on until the
 * evidence is restored or the decision is redone; the review and award steps already refuse such an offer.
 */
export function evidenceConsistency(db: DatabaseSync, now: Date = new Date()) {
  const inconsistencies: EvidenceInconsistency[] = [];
  const snapshots = (tender: string, actionId: string) => db.prepare(`SELECT evidence_id, content_snapshot, content_sha256
    FROM offer_submission_evidence WHERE tender_id = ? AND action_id = ?`).all(tender, actionId) as Row[];
  const check = (decision: EvidenceInconsistency["decision"], id: string, offer: Row, references: string[], held: Row[]) => {
    for (const evidenceId of references) {
      const item = held.find((row) => row.evidence_id === evidenceId);
      const problem = !item ? "evidence-missing"
        : createHash("sha256").update(String(item.content_snapshot)).digest("hex") !== item.content_sha256 ? "evidence-hash-mismatch" : null;
      if (problem) inconsistencies.push({ decision, decision_id: id, tender: offer.tender_id, supplier_organisation: offer.supplier_org,
        offer_version: offer.offer_version, evidence_id: evidenceId, problem });
    }
  };
  const accepted = db.prepare(`SELECT action_id, tender_id, supplier_org, offer_version, evidence_ids_json FROM offer_submissions
    WHERE accepted = 1 AND action_kind = 'submit' ORDER BY created_at, action_id`).all() as Row[];
  for (const action of accepted) check("offer-acceptance", action.action_id, action,
    JSON.parse(String(action.evidence_ids_json)), snapshots(action.tender_id, action.action_id));
  // A review or assessment relies on the evidence of the accepted submission of the offer version it assessed.
  const submissionFor = (tender: string, supplier: string, version: string) => accepted.filter((action) =>
    action.tender_id === tender && action.supplier_org === supplier && action.offer_version === version).at(-1);
  const reviews = db.prepare(`SELECT review_id, tender_id, supplier_org, offer_version, evidence_refs_json FROM offer_reviews
    WHERE status IN ('completed', 'manual-assessment-completed') ORDER BY id`).all() as Row[];
  for (const review of reviews) {
    const submission = submissionFor(review.tender_id, review.supplier_org, review.offer_version);
    check("offer-review", review.review_id, review, JSON.parse(String(review.evidence_refs_json)),
      submission ? snapshots(submission.tender_id, submission.action_id) : []);
  }
  const assessments = db.prepare(`SELECT a.assessment_id, r.tender_id, a.supplier_org, a.offer_version, a.evidence_refs
    FROM award_assessments a JOIN offer_reviews r ON r.review_id = a.review_id ORDER BY a.id`).all() as Row[];
  for (const assessment of assessments) {
    const submission = submissionFor(assessment.tender_id, assessment.supplier_org, assessment.offer_version);
    check("officer-assessment", assessment.assessment_id, assessment, JSON.parse(String(assessment.evidence_refs)),
      submission ? snapshots(submission.tender_id, submission.action_id) : []);
  }
  return {
    checked_at: now.toISOString(),
    scope: "accepted offer submissions, completed offer reviews and officer assessments in this workspace; evidence held in the same store",
    decisions_checked: accepted.length + reviews.length + assessments.length,
    status: inconsistencies.length ? "inconsistent" : "consistent",
    inconsistencies,
    not_covered: ["ledger digests", "evidence held in any other store", "tender workspace images"],
  };
}
