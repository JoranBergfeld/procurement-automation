import type { DatabaseSync } from "node:sqlite";

const tenders = [
  { id: "SYN-LIMIT-001", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
  { id: "SYN-LIMIT-002", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
  { id: "SYN-VARIANTS-001", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine"] },
  { id: "SYN-REVIEW-001", deadline: "2020-05-01T09:00:00.000Z", organisations: ["org-amber-pine", "org-silver-birch"] },
  { id: "GEO-T1", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine"] },
  { id: "GEO-T2", deadline: "2099-12-31T23:59:59.000Z", organisations: ["org-amber-pine"] },
];
const geoTenders = ["GEO-T1", "GEO-T2"];

const initialVersions = [
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-A-7f31c4", amount: 50000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-v2",
    content: "SYNTHETIC-OFFER-A-V2", amount: 51000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-amber-pine", version: "offer-A-match-v1",
    content: "MATCH001-SUPPLIER-A-OFFER-9C21", amount: 50500, status: "draft",
  },
  {
    tender: "SYN-LIMIT-001", organisation: "org-silver-birch", version: "offer-B-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-B-2a90d6", amount: 51000, status: "accepted",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-5c8e12", amount: 52000, status: "accepted",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v2",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-REV2-1d6b73", amount: 53000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-amber-pine", version: "offer-C-v3",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-C-RESUBMIT-6b9f82", amount: 54000, status: "draft",
  },
  {
    tender: "SYN-LIMIT-002", organisation: "org-silver-birch", version: "offer-D-v1",
    content: "SYNTHETIC-CONFIDENTIAL-OFFER-D-b49f20", amount: 54000, status: "accepted",
  },
  { tender: "GEO-T1", organisation: "org-amber-pine", version: "A1", content: "SYNTHETIC-GEO-T1-OFFER-A1-4c7d19", amount: 40000, status: "draft" },
  { tender: "GEO-T2", organisation: "org-amber-pine", version: "A0", content: "SYNTHETIC-GEO-T2-OFFER-A0-91be05", amount: 40000, status: "accepted" },
  { tender: "GEO-T2", organisation: "org-amber-pine", version: "A1", content: "SYNTHETIC-GEO-T2-OFFER-A1-2f6a3c", amount: 41000, status: "draft" },
];

const evidenceFixtures = [
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v1", "evidence-A-v1-spec", "Synthetic A specification evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v1", "evidence-A-v1-price", "Synthetic A price evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-v2", "evidence-A-v2-spec", "Synthetic A revised evidence", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-match-v1", "evidence-A-match-spec", "Synthetic matched-journey specification", 1],
  ["SYN-LIMIT-001", "org-amber-pine", "offer-A-match-v1", "evidence-A-match-price", "Synthetic matched-journey price", 1],
  ["SYN-LIMIT-001", "org-silver-birch", "offer-B-v1", "evidence-B-v1-spec", "Synthetic B specification evidence", 1],
  ["SYN-LIMIT-001", "org-silver-birch", "offer-B-v1", "evidence-B-v1-price", "Synthetic B price evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-spec", "Synthetic C specification evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-price", "Synthetic C price evidence", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v2", "evidence-C-v2-inaccessible", "Synthetic inaccessible C evidence", 0],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v3", "evidence-C-v3-spec", "Synthetic C resubmission specification", 1],
  ["SYN-LIMIT-002", "org-amber-pine", "offer-C-v3", "evidence-C-v3-price", "Synthetic C resubmission price", 1],
  ["SYN-LIMIT-002", "org-silver-birch", "offer-D-v1", "evidence-D-v1-spec", "Synthetic D specification evidence", 1],
  ["SYN-LIMIT-002", "org-silver-birch", "offer-D-v1", "evidence-D-v1-price", "Synthetic D price evidence", 1],
  ["GEO-T1", "org-amber-pine", "A1", "evidence-GEO-T1-A1-spec", "Synthetic GEO-T1 A1 specification evidence", 1],
  ["GEO-T1", "org-amber-pine", "A1", "evidence-GEO-T1-A1-price", "Synthetic GEO-T1 A1 price evidence", 1],
  ["GEO-T2", "org-amber-pine", "A1", "evidence-GEO-T2-A1-spec", "Synthetic GEO-T2 A1 specification evidence", 1],
  ["GEO-T2", "org-amber-pine", "A1", "evidence-GEO-T2-A1-price", "Synthetic GEO-T2 A1 price evidence", 1],
] as const;

export function seedOffers(db: DatabaseSync): void {
  const tender = db.prepare("INSERT OR IGNORE INTO offer_tenders VALUES (?, ?, 1)");
  const membership = db.prepare("INSERT OR IGNORE INTO offer_supplier_memberships VALUES (?, ?)");
  for (const fixture of tenders) {
    tender.run(fixture.id, fixture.deadline);
    for (const organisation of fixture.organisations) membership.run(fixture.id, organisation);
  }
  const procedure = db.prepare("INSERT OR IGNORE INTO offer_procedure VALUES (?, ?, ?)");
  procedure.run("SYN-LIMIT-001", 0, 0);
  procedure.run("SYN-LIMIT-002", 0, 1);
  procedure.run("SYN-VARIANTS-001", 1, 0);
  for (const id of geoTenders) {
    procedure.run(id, 0, 0);
    db.prepare("INSERT OR IGNORE INTO cases VALUES (?, 'Synthetic regional-confirmation exercise tender', 'geo-exercise-fixture', 1, ?)")
      .run(id, "2026-01-01T00:00:00.000Z");
    db.prepare(`INSERT OR IGNORE INTO case_limit_versions VALUES (?, 1, 'geo-exercise-limits-v1', 'published', 'geo-exercise-policy',
      'synthetic-exercise-fixture', '2026-01-01', '{"maximum_total_value_eur":85000}', '{}', NULL, 'geo-exercise-fixture', ?)`)
      .run(id, "2026-01-01T00:00:00.000Z");
  }
  const version = db.prepare(`INSERT OR IGNORE INTO offer_versions
    (tender_id, supplier_org, offer_version, content, amount_eur, status, current)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const baseline = db.prepare(`UPDATE offer_events SET kind = 'baseline-current-version'
    WHERE id = (SELECT MIN(id) FROM offer_events WHERE tender_id = ? AND supplier_org = ?)
      AND kind = 'current-set' AND offer_version = ?`);
  for (const fixture of initialVersions) {
    const inserted = version.run(fixture.tender, fixture.organisation, fixture.version, fixture.content, fixture.amount, fixture.status,
      Number(fixture.status === "accepted"));
    if (inserted.changes && fixture.status === "accepted") baseline.run(fixture.tender, fixture.organisation, fixture.version);
  }
  const evidence = db.prepare("INSERT OR IGNORE INTO offer_evidence VALUES (?, ?, ?, ?, ?, ?)");
  for (const [tenderId, organisation, offerVersion, evidenceId, content, available] of evidenceFixtures) {
    evidence.run(evidenceId, tenderId, organisation, offerVersion, content, available);
  }
}

export function seedOfferAccess(db: DatabaseSync): void {
  db.prepare("INSERT OR IGNORE INTO access_people VALUES (?, ?, ?)")
    .run("auditor-geo-001", "synthetic-audit", "auditor");
  const assign = db.prepare(`INSERT OR IGNORE INTO access_assignments
    (subject, organisation, case_id, action, status, granted_by) VALUES (?, ?, ?, ?, 'active', 'synthetic-seed')`);
  for (const [reference, auditor, organisation] of [
    ["SYN-LIMIT-001", "auditor-limit-001", "synthetic-authority"],
    ["SYN-LIMIT-002", "auditor-limit-002", "synthetic-authority"],
    ["GEO-T1", "auditor-geo-001", "synthetic-audit"],
    ["GEO-T2", "auditor-geo-001", "synthetic-audit"],
  ]) {
    assign.run(auditor, organisation, reference, "audit-offers");
    assign.run(auditor, organisation, reference, "view-deadline-snapshot");
  }
  for (const reference of ["SYN-LIMIT-001", "SYN-LIMIT-002", "SYN-REVIEW-001", ...geoTenders]) {
    assign.run("officer-case-001", "synthetic-authority", reference, "view-deadline-snapshot");
  }
  assign.run("auditor-limit-002", "synthetic-authority", "SYN-REVIEW-001", "view-deadline-snapshot");
  assign.run("officer-case-001", "synthetic-authority", "SYN-VARIANTS-001", "view-offer-readiness");
  const exercise = db.prepare("INSERT OR IGNORE INTO offer_exercise_tenders VALUES (?)");
  for (const reference of geoTenders) exercise.run(reference);
}

export function seedOfferExerciseAssignments(db: DatabaseSync): void {
  const assign = db.prepare("INSERT OR IGNORE INTO offer_exercise_assignments VALUES (?, ?, 'active')");
  for (const reference of geoTenders) assign.run(reference, "offer-exercise-controller");
}
