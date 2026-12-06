import type { DatabaseSync } from "node:sqlite";

export function seedTransparency(db: DatabaseSync): void {
  const member = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  member.run("case-a", "org-amber-pine");
  member.run("case-t", "org-amber-pine");
  member.run("case-t", "org-silver-birch");
  const person = db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)");
  for (const [identity, kind] of Object.entries({
    "scoped-reviewer": "reviewer", "reviewer-trans-c": "reviewer",
    "auditor-trans-a": "auditor", "auditor-trans-t": "auditor", "supervisor-trans": "records-supervisor",
  })) person.run(identity, "org-procurement-authority", kind);
  const requested = new Date();
  db.prepare("INSERT OR IGNORE INTO transparency_review_requests VALUES (?, ?, ?, ?, ?)").run("review-request", "case-a",
    requested.toISOString(), new Date(requested.getTime() + 5 * 86_400_000).toISOString(), "delayed");
}

export function seedTransparencyRecords(db: DatabaseSync): void {
  const assign = db.prepare("INSERT OR IGNORE INTO transparency_assignments VALUES (?, ?, ?, 'active')");
  for (const [caseId, role, identities] of [
    ["case-a", "reviewer", ["reviewer-trans-a", "scoped-reviewer"]],
    ["case-c", "reviewer", ["reviewer-trans-c"]],
    ["case-t", "reviewer", ["reviewer-trans-t"]],
    ["case-a", "auditor", ["auditor-trans-a"]],
    ["case-c", "auditor", ["auditor-trans-a"]],
    ["case-t", "auditor", ["auditor-trans-t"]],
    ["case-a", "records-supervisor", ["supervisor-trans"]],
    ["case-c", "records-supervisor", ["supervisor-trans"]],
    ["case-t", "records-supervisor", ["supervisor-trans"]],
    ["case-t", "disclosure-officer", ["disclosure-officer"]],
  ] as const) {
    for (const identity of identities) assign.run(caseId, identity, role);
  }
  const protectedRecord = db.prepare("INSERT OR IGNORE INTO transparency_protected_evidence VALUES (?, ?, ?)");
  protectedRecord.run("case-a", "case-a-evidence", "Synthetic protected case A evidence");
  protectedRecord.run("case-c", "case-c-evidence", "Synthetic protected case C evidence TRANS001-C-PROTECTED-8f52");
  protectedRecord.run("case-t", "case-t-evidence", "Synthetic protected case T evidence");

  const events = [
    { id: "submission-a", status: "completed", source: "platform-observed", actor: "supplier-a-representative", time: "2026-01-01T10:00:00Z" },
    { id: "communication-a", status: "pending", source: "supplier-reported", actor: "supplier-a-agent", time: "2026-01-01T11:00:00Z" },
    { id: "action-a", status: "failed", source: "platform-observed", actor: "supplier-a-agent", time: "2026-01-01T12:00:00Z", reason: "synthetic permitted reason" },
    { id: "government-a", status: "completed", source: "platform-observed", actor: "procurement officer", time: "2026-01-01T13:00:00Z" },
    { id: "original-a", value: "original", time: "2026-01-02T10:00:00Z" },
    { id: "correction-a", corrects: "original-a", value: "corrected", time: "2026-01-03T10:00:00Z" },
  ];
  const snapshot = db.prepare(`INSERT OR IGNORE INTO transparency_supplier_records
    (case_id, organisation, scope, as_of, events_json, record_json, content, integrity_sha256, verification_basis, completeness_assertion)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  snapshot.run("case-a", "org-amber-pine", "case-a/supplier-a", "2026-01-03T12:00:00Z", JSON.stringify(events), null,
    "TRANS001-A-RECORD-73c1", "952595928a1114973b2a0d75695ef3418ea1ab59a20961484c127e653be2cfc0", "synthetic-fixed-fixture-manifest", "complete");

  const shared = [{ id: "shared-clarification", source: "platform-observed", actor: "procurement officer",
    time: "2026-02-01T10:00:00Z", question: "Synthetic shared question", answer: "Synthetic shared answer" }];
  const participant = db.prepare("INSERT OR IGNORE INTO transparency_participants VALUES (?, ?, ?, ?, ?)");
  for (const item of [
    { party: "supplier-a", organisation: "org-amber-pine", name: "Fictional Supplier Aspen", identifier: "A-TENDER-IDENTIFIER-91d4", content: "TRANS002-A-PRIVATE-91d4" },
    { party: "supplier-b", organisation: "org-silver-birch", name: "Fictional Supplier Birch", identifier: "B-TENDER-IDENTIFIER-c602", content: "TRANS002-B-PRIVATE-c602" },
  ]) {
    participant.run("case-t", item.organisation, item.party, item.name, item.identifier);
    snapshot.run("case-t", item.organisation, `case-t/${item.party}`, "2026-02-02T12:00:00Z", JSON.stringify(shared),
      JSON.stringify({ name: item.name, identifier: item.identifier, content: item.content }), null, null, null, "unknown");
  }
  db.prepare("INSERT OR IGNORE INTO transparency_disclosure_policies VALUES (?, ?, ?, ?, ?, 'active')")
    .run("case-t", "synthetic-disclosure-v1", "org-amber-pine", JSON.stringify({ name: "Fictional Supplier Birch" }),
      "synthetic test rule: disclose fictional name only");
}
