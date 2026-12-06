import { DatabaseSync } from "node:sqlite";
import { initializeWorkspace } from "../../../src/storage/initialize.ts";
import { caseProductContext, saveCaseProductContext } from "../../../src/officer-workspace/product-data.ts";
import { workspaceReportingEvidence } from "../../../src/reporting/campaign.ts";

const created = "2026-01-01T00:00:00Z";
export const reportAsOf = "2026-01-10T00:00:00Z";

export function recordedReportingFixture() {
  const db = new DatabaseSync(":memory:");
  initializeWorkspace(db, "empty");
  for (const [reference, procedure] of [["CASE-100", "open-procedure"], ["CASE-200", "open-procedure"],
    ["CASE-300", "below-threshold"]]) {
    db.prepare("INSERT INTO cases VALUES (?, 'Example need', 'planner', 1, ?)").run(reference, created);
    saveCaseProductContext(db, caseProductContext(db, reference, "planner",
      new URLSearchParams({ procedure_type: procedure }), undefined, created));
  }
  const effort = db.prepare(`INSERT INTO effort_reports
    VALUES (?, ?, ?, ?, ?, 'activity', 'self-report', 'planner', NULL, '2026-01-02T00:00:00Z')`);
  effort.run("buyer-measured", "CASE-100", "buyer", 8, "measured");
  effort.run("buyer-estimate", "CASE-100", "buyer", 2, "stubbed-estimate");
  effort.run("supplier-measured", "CASE-100", "supplier-one", 3, "measured");
  effort.run("buyer-partial", "CASE-200", "buyer", 7, "measured");
  effort.run("supplier-partial", "CASE-200", "supplier-two", 4, "measured");
  const complete = db.prepare("INSERT INTO effort_completeness VALUES (?, ?, 'planner', '2026-01-04T00:00:00Z')");
  complete.run("CASE-100", "buyer");
  complete.run("CASE-100", "supplier-one");
  db.prepare(`INSERT INTO offer_submissions
    (action_id, tender_id, supplier_org, actor_id, offer_version, signed_version, amount_eur, payload,
      evidence_ids_json, request_hash, status, accepted, signature_mode, secondary_confirmation,
      confirmation_within_timeout, acknowledged, reason, created_at, action_kind)
    VALUES ('action-100', 'CASE-100', 'supplier-one', 'supplier-user', 'v1', 'v1', 123, 'private bid',
      '[]', 'hash', 'accepted', 1, 'simulated', 'positive', 1, 1, '', '2026-01-03T00:00:00Z', 'submit')`).run();
  db.prepare(`INSERT INTO response_sme_confirmations VALUES
    ('CASE-100', 'supplier-one', 'action-100', 'yes', 'self-declaration', 'response', 'supplier-user',
      '2026-01-02T00:00:00Z')`).run();
  const application = db.prepare(`INSERT INTO review_application_events
    (id, case_reference, review_reference, filed_on, applicant_role, decision, status, outcome,
      evidence_request_ids_json, actor, recorded_at, action) VALUES (?, ?, ?, '2026-01-02', 'supplier', 'decision',
      ?, ?, '[]', 'planner', ?, ?)`);
  application.run("application-100", "CASE-100", "review-100", "pending", "pending", "2026-01-03T00:00:00Z", "created");
  application.run("application-100", "CASE-100", "review-100", "resolved", "upheld", "2026-01-06T00:00:00Z", "updated");
  const coverage = db.prepare(`INSERT INTO review_application_coverage_events
    (case_reference, challengeable, complete, actor, recorded_at) VALUES ('CASE-100', 'yes', ?, 'planner', ?)`);
  coverage.run("yes", "2026-01-04T00:00:00Z");
  coverage.run("no", "2026-01-06T00:00:00Z");
  coverage.run("yes", "2026-01-08T00:00:00Z");
  return {
    db,
    evidence: (references = ["CASE-100", "CASE-200", "CASE-300"], asOf = reportAsOf) =>
      workspaceReportingEvidence(db, references, asOf),
  };
}
